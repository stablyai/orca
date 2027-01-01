import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, open, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { JsonlRpcAgentConnection } from '../../../jsonl-rpc/agent-connection'
import { awaitProviderSpawn } from '../../../provider-process/provider-child'
import { JsonlRpcResponseError } from '../../../jsonl-rpc/peer-reply'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { PI_BOT_TOOLS_ENV } from '../../../bots/tools/bot-tools-pi'
import { PI_BACKGROUND_WORK_DIR_ENV } from '../background-work/rpc-background-work-bridge-source'
import type { PiRpcResolvedLaunch } from '../launch/rpc-launch-resolution'
import { piRpcSessionlessEnvironment } from '../launch/rpc-launch'
import type { PiRpcModel } from '../options/rpc-model-schema'
import { PI_RPC_PEER_OPTIONS } from '../prompts/rpc-prompt'
import { piRpcStateSchema } from '../rpc-protocol'
import {
  piBackgroundCompactionTriggerTokens,
  resolveAppendedCompactionLeafId
} from './pi-compaction-settings'
import { PI_PREPARED_COMPACTION_FILENAME } from './rpc-background-compaction-extension'

const HELPER_STATE_TIMEOUT_MS = 15_000
const HELPER_COMPACT_TIMEOUT_MS = 120_000
const MAX_UNSUPPORTED_MODELS = 64
const REPREPARE_GROWTH_RATIO = 0.15

export type PiBackgroundCompactionLastRun = {
  epoch: number
  sessionFile: string
  modelKey: string
  usedTokens: number
}

export function shouldPreparePiBackgroundCompaction(
  point: number,
  usedTokens: number,
  sessionFile: string,
  modelKey: string,
  compactionEpoch: number,
  prev: PiBackgroundCompactionLastRun | undefined
): boolean {
  if (usedTokens < piBackgroundCompactionTriggerTokens(point)) {
    return false
  }
  if (
    prev &&
    prev.epoch === compactionEpoch &&
    prev.sessionFile === sessionFile &&
    prev.modelKey === modelKey
  ) {
    return usedTokens - prev.usedTokens >= Math.floor(point * REPREPARE_GROWTH_RATIO)
  }
  return true
}

export type PiBackgroundCompactionDeps = {
  launch: PiRpcResolvedLaunch
  probeDirectory: string | null
  reattached?: boolean
  reattachedWithoutHook?: boolean
  backgroundCompaction?: () => boolean
  copyUnsupportedModels: Set<string>
  logger: StructuredAgentSessionLogger
  sessionId: string
  isSessionLive: () => boolean
  isCompacting: () => boolean
}

export async function removePreparedPiCompaction(probeDirectory: string): Promise<boolean> {
  try {
    await rm(join(probeDirectory, PI_PREPARED_COMPACTION_FILENAME), { force: true })
    return true
  } catch {
    return false
  }
}

export function recordUnsupportedPiModel(models: Set<string>, key: string): void {
  if (models.size >= MAX_UNSUPPORTED_MODELS) {
    models.delete(models.values().next().value ?? '')
  }
  models.add(key)
}

const compactResultSchema = lazyZodSchema(() =>
  z.object({
    summary: z.string().min(1),
    firstKeptEntryId: z.string().min(1),
    tokensBefore: z.number().nonnegative(),
    estimatedTokensAfter: z.number().nonnegative().optional(),
    usage: z.record(z.string(), z.unknown()).optional(),
    details: z.unknown().optional()
  })
)

function helperEnvironment(launch: PiRpcResolvedLaunch) {
  const base = piRpcSessionlessEnvironment(launch.env ?? {})
  delete base.env[PI_BACKGROUND_WORK_DIR_ENV]
  delete base.env[PI_BOT_TOOLS_ENV]
  return {
    env: base.env,
    envToDelete: [
      ...new Set([
        ...(launch.envToDelete ?? []),
        ...base.envToDelete,
        PI_BACKGROUND_WORK_DIR_ENV,
        PI_BOT_TOOLS_ENV
      ])
    ]
  }
}

async function readTailSince(file: string, offset: number): Promise<string> {
  const handle = await open(file, 'r')
  try {
    const { size } = await handle.stat()
    if (size <= offset) {
      return ''
    }
    const buf = Buffer.alloc(size - offset)
    const { bytesRead } = await handle.read(buf, 0, buf.length, offset)
    return buf.subarray(0, bytesRead).toString('utf8')
  } finally {
    await handle.close()
  }
}

function isModelUnavailableError(message: string): boolean {
  return /model not found|unknown model|not found/i.test(message)
}

export async function runPiBackgroundCompactionHelper(input: {
  launch: PiRpcResolvedLaunch
  probeDirectory: string
  sessionFile: string
  model: PiRpcModel
  signal: AbortSignal
  shouldCommit: () => boolean
  onBeforeWrite: () => void
  onUnsupportedModel: () => void
}): Promise<boolean> {
  const { launch, probeDirectory, sessionFile, model, signal } = input
  if (signal.aborted) {
    return false
  }
  const tempDir = await mkdtemp(join(tmpdir(), 'orca-pi-bg-compact-'))
  let helper: JsonlRpcAgentConnection | undefined
  let staged: string | undefined
  let renamed = false
  const onAbort = () => void helper?.close().catch(() => {})
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    const snapshotFile = join(tempDir, 'snapshot.jsonl')
    await copyFile(sessionFile, snapshotFile)
    if (signal.aborted) {
      return false
    }
    const initialSize = (await stat(snapshotFile)).size
    if (signal.aborted) {
      return false
    }
    const args = [
      ...(launch.prefixArgs ?? []),
      '--mode',
      'rpc',
      '--session',
      snapshotFile,
      '--no-extensions',
      // An endpoint profile's provider exists only through its extension.
      ...(launch.endpointProfile ? ['--extension', launch.endpointProfile.extension] : []),
      '--no-skills',
      ...(launch.supportsLimitedTools ? ['--no-tools', '--no-mcp'] : [])
    ]
    helper = new JsonlRpcAgentConnection(
      { command: launch.command, args, cwd: launch.cwd, ...helperEnvironment(launch) },
      { peer: PI_RPC_PEER_OPTIONS }
    )
    await awaitProviderSpawn(helper, signal)
    const state = piRpcStateSchema.safeParse(
      await helper.request('get_state', {}, { timeoutMs: HELPER_STATE_TIMEOUT_MS })
    )
    if (signal.aborted) {
      return false
    }
    if (
      !state.success ||
      state.data.model?.provider !== model.provider ||
      state.data.model?.id !== model.id
    ) {
      try {
        await helper.request(
          'set_model',
          { provider: model.provider, modelId: model.id },
          { timeoutMs: HELPER_STATE_TIMEOUT_MS }
        )
      } catch (error) {
        if (error instanceof JsonlRpcResponseError && isModelUnavailableError(error.message)) {
          input.onUnsupportedModel()
          return false
        }
        throw error
      }
    }
    const compacted = compactResultSchema.safeParse(
      await helper.request('compact', {}, { timeoutMs: HELPER_COMPACT_TIMEOUT_MS })
    )
    if (!compacted.success || signal.aborted || !input.shouldCommit()) {
      return false
    }
    const branchLeafId = resolveAppendedCompactionLeafId(
      await readTailSince(snapshotFile, initialSize)
    )
    if (!branchLeafId || signal.aborted || !input.shouldCommit()) {
      return false
    }
    input.onBeforeWrite()
    await mkdir(probeDirectory, { recursive: true })
    const target = join(probeDirectory, PI_PREPARED_COMPACTION_FILENAME)
    staged = `${target}.${randomUUID()}.tmp`
    await writeFile(
      staged,
      JSON.stringify({
        sessionFile,
        modelProvider: model.provider,
        modelId: model.id,
        branchLeafId,
        ...compacted.data
      })
    )
    if (signal.aborted || !input.shouldCommit()) {
      return false
    }
    await rename(staged, target)
    renamed = true
    if (signal.aborted || !input.shouldCommit()) {
      await rm(target, { force: true }).catch(() => {})
      return false
    }
    return true
  } finally {
    signal.removeEventListener('abort', onAbort)
    if (staged && !renamed) {
      await rm(staged, { force: true }).catch(() => {})
    }
    await helper?.close().catch(() => {})
    await rm(tempDir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
  }
}
