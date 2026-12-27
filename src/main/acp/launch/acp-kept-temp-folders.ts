import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rmdir } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { z } from 'zod'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { DaemonClient } from '../../daemon/transport/client/daemon-client'
import type { ProviderRelayListResult } from '../../daemon/protocol/daemon-provider-relay-protocol'
import {
  durableWriteTempPath,
  syncDirectory,
  writeFileDurable
} from '../../filesystem/durable-file-write'
import { removeTreeWithReadOnlyFolders } from '../../filesystem/read-only-tree-removal'
import { launchPreparationFailure } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { resolveSharedServerTempRoot } from '../shared-server/acp-shared-server-process'

export const ACP_KEPT_TEMP_OWNER_FILE = '.orca-owner.json'
const rootOperations = new Map<string, Promise<void>>()
const activeFolders = new Set<string>()
const heldFolders = new Map<string, () => void>()
const ownerSchema = lazyZodSchema(() => {
  const nonEmptyString = z.string().min(1).max(256)
  return z.object({
    version: z.literal(1),
    attemptId: nonEmptyString,
    agent: nonEmptyString,
    createdAtMs: z.number(),
    observedAtMs: z.number().optional(),
    spawnDeadlineAtMs: z.int().optional(),
    daemon: z.object({
      instance: nonEmptyString,
      pid: z.int().positive(),
      startedAtMs: z.number()
    }),
    relayId: nonEmptyString.optional(),
    agentProcess: z
      .object({ pid: z.int().positive(), startedAtMs: z.number().nullable() })
      .optional(),
    accountKey: z.string().optional()
  })
})

export type AcpKeptTempOwner = z.infer<typeof ownerSchema>

export const acpKeptTempFolderActive = (path: string): boolean => activeFolders.has(path)

export const acpKeptTempRootHasHeld = (root: string): boolean => {
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`
  for (const path of heldFolders.keys()) {
    if (path.startsWith(prefix)) {
      return true
    }
  }
  return false
}

export function keptTempExitObserved(path: string): void {
  const settle = heldFolders.get(path)
  if (settle) {
    heldFolders.delete(path)
    settle()
  }
}

export function acpSharedRelayChatKeyForAttempt(agent: string, attemptId: string): string {
  return `acp-shared:${agent}:${attemptId}`
}

export function acpSharedRelayAttemptId(chatKey: string, agent: string): string | undefined {
  const prefix = `acp-shared:${agent}:`
  return chatKey.startsWith(prefix) && chatKey.length > prefix.length
    ? chatKey.slice(prefix.length)
    : undefined
}

export function acpKeptTempRoot(
  dataDirectory: string,
  agent: string,
  poolKey = ''
): Promise<string> {
  return resolveSharedServerTempRoot(join(dataDirectory, 'acp-kept-temp', agent, poolKey), 16)
}

export function parseAcpKeptTempOwner(raw: string): AcpKeptTempOwner | null {
  try {
    return ownerSchema.safeParse(JSON.parse(raw)).data ?? null
  } catch {
    return null
  }
}

export async function removeKeptAcpFolder(
  path: string,
  logger?: StructuredAgentSessionLogger
): Promise<boolean> {
  try {
    await removeTreeWithReadOnlyFolders(path)
    return true
  } catch (error) {
    logger?.warn('ACP kept temp folder not removed', { scope: 'acp-kept-temp', path, error })
    return false
  }
}

function keptFolderRelease(
  root: string,
  path: string,
  logger?: StructuredAgentSessionLogger
): (proven: boolean) => Promise<void> {
  let releasing: Promise<void> | undefined
  return (proven) =>
    (releasing ??= (async () => {
      if (proven) {
        await removeKeptAcpFolder(path, logger)
        await runKeyedSerializedOperation(rootOperations, root, () => rmdir(root)).catch(() => {})
        heldFolders.delete(path)
      }
      activeFolders.delete(path)
    })())
}

export async function allocateAcpKeptTempFolder(input: {
  dataDirectory: string
  agent: string
  daemon: AcpKeptTempOwner['daemon']
  accountKey?: string
  poolKey?: string
  attemptId?: string
  spawnDeadlineAtMs?: number
  logger?: StructuredAgentSessionLogger
}) {
  const root = await acpKeptTempRoot(input.dataDirectory, input.agent, input.poolKey)
  const createRun = async (): Promise<string> => {
    await mkdir(root, { recursive: true, mode: 0o700 })
    return mkdtemp(join(root, 'run-'))
  }
  let path: string
  try {
    path = await runKeyedSerializedOperation(rootOperations, root, () =>
      createRun().catch((error: NodeJS.ErrnoException) => {
        // Another process can still remove the empty root during mkdir or before mkdtemp.
        if (error.code !== 'ENOENT' && error.code !== 'EEXIST') {
          throw error
        }
        return createRun()
      })
    )
  } catch (error) {
    throw launchPreparationFailure(error)
  }
  let owner: AcpKeptTempOwner = {
    version: 1,
    attemptId: input.attemptId ?? randomUUID(),
    agent: input.agent,
    createdAtMs: Date.now(),
    daemon: input.daemon,
    accountKey: input.accountKey,
    spawnDeadlineAtMs: input.spawnDeadlineAtMs
  }
  const ownerPath = join(path, ACP_KEPT_TEMP_OWNER_FILE)
  const save = () =>
    writeFileDurable(durableWriteTempPath(ownerPath), ownerPath, JSON.stringify(owner), 0o600)
  const release = keptFolderRelease(root, path, input.logger)
  activeFolders.add(path)
  try {
    await save()
    await syncDirectory(root)
  } catch (error) {
    await release(true)
    throw launchPreparationFailure(error)
  }
  return {
    path,
    attemptId: owner.attemptId,
    currentOwner: () => owner,
    async updateOwner(patch: Pick<AcpKeptTempOwner, 'relayId' | 'agentProcess' | 'observedAtMs'>) {
      owner = { ...owner, ...patch }
      await save()
    },
    holdUntilSwept(onSettled: () => void) {
      activeFolders.delete(path)
      heldFolders.set(path, onSettled)
    },
    removeIfProvenExited: release,
    removeUnused: () => release(true)
  }
}

export type AcpKeptTempFolder = Awaited<ReturnType<typeof allocateAcpKeptTempFolder>>

/** Adopts a preserved kept temp folder matching a kept relay so the sweep leaves it alone. */
export async function adoptAcpKeptTempFolderForRelay(input: {
  dataDirectory: string
  agent: string
  poolKey: string
  relayId: string
  attemptId?: string
  daemonInstance: string
  logger?: StructuredAgentSessionLogger
}): Promise<AcpKeptTempFolder | null> {
  const root = await acpKeptTempRoot(input.dataDirectory, input.agent, input.poolKey)
  for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory() || !entry.name.startsWith('run-')) {
      continue
    }
    const path = join(root, entry.name)
    if (activeFolders.has(path) || heldFolders.has(path)) {
      continue
    }
    let owner = parseAcpKeptTempOwner(
      await readFile(join(path, ACP_KEPT_TEMP_OWNER_FILE), 'utf8').catch(() => '')
    )
    if (
      activeFolders.has(path) ||
      heldFolders.has(path) ||
      !owner ||
      owner.daemon.instance !== input.daemonInstance ||
      (owner.relayId !== input.relayId && (!input.attemptId || owner.attemptId !== input.attemptId))
    ) {
      continue
    }
    activeFolders.add(path)
    const ownerPath = join(path, ACP_KEPT_TEMP_OWNER_FILE)
    const release = keptFolderRelease(root, path, input.logger)
    return {
      path,
      attemptId: owner.attemptId,
      currentOwner: () => owner!,
      async updateOwner(patch) {
        owner = { ...owner!, ...patch }
        await writeFileDurable(
          durableWriteTempPath(ownerPath),
          ownerPath,
          JSON.stringify(owner),
          0o600
        )
      },
      holdUntilSwept(onSettled) {
        activeFolders.delete(path)
        heldFolders.set(path, onSettled)
      },
      removeIfProvenExited: release,
      removeUnused: () => release(true)
    }
  }
  return null
}

export function listAcpSpawnFences(
  client: DaemonClient,
  timeoutMs: number,
  filter?: string[] | { relayIds?: string[]; chatKeys?: string[] }
) {
  const scope = Array.isArray(filter) ? { relayIds: filter } : filter
  return client.request<ProviderRelayListResult>(
    'relayList',
    {
      spawnFenceProof: true,
      ...(scope?.relayIds !== undefined ? { relayIds: scope.relayIds } : {}),
      ...(scope?.chatKeys !== undefined ? { chatKeys: scope.chatKeys } : {})
    },
    timeoutMs
  )
}

export function validAcpSpawnFenceWatermark(value: number | undefined): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0
}

/** Negotiate with the selected start before making any reservation files. */
export async function reserveAcpKeptTempFolder(
  client: DaemonClient,
  input: Pick<
    Parameters<typeof allocateAcpKeptTempFolder>[0],
    'dataDirectory' | 'agent' | 'accountKey' | 'poolKey' | 'attemptId' | 'logger'
  >
) {
  const identity = client.getDaemonIdentity()
  if (!identity?.launchNonce) {
    return null
  }
  const result = await listAcpSpawnFences(client, 1_000, []).catch(() => null)
  if (
    result?.daemonInstance !== identity.launchNonce ||
    !validAcpSpawnFenceWatermark(result.spawnFencedThroughMs) ||
    !Number.isSafeInteger(result.spawnFencedThroughMs + 30_000) ||
    client.getDaemonIdentity()?.launchNonce !== identity.launchNonce
  ) {
    return null
  }
  const spawnFence = {
    instance: identity.launchNonce,
    deadlineAtMs: result.spawnFencedThroughMs + 30_000
  }
  const folder = await allocateAcpKeptTempFolder({
    ...input,
    daemon: {
      instance: identity.launchNonce,
      pid: identity.pid,
      startedAtMs: identity.startedAtMs
    },
    spawnDeadlineAtMs: spawnFence.deadlineAtMs
  })
  return {
    folder,
    spawnFence,
    chatKey: acpSharedRelayChatKeyForAttempt(input.agent, folder.attemptId)
  }
}
