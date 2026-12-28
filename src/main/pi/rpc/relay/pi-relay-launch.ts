import { createHash } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import {
  launchRelayedProviderProcess,
  type ProviderRelayLaunch,
  type RelayedProviderProcess
} from '../../../provider-relay/app-provider-relays'
import { directProviderSpawnAdmission } from '../../../provider-relay/provider-relay-route'
import type { ProviderRelayKeepSpec } from '../../../daemon/protocol/daemon-provider-relay-protocol'
import type { ProviderProcessLaunch } from '../../../provider-process/provider-process-launch'
import { AgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { readProcessStartTimeMs } from '../../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import type { StructuredAgentSessionAcquireInput } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { JsonlRpcRecord } from '../../../jsonl-rpc/peer'
import type { RelayedProviderChild } from '../../../provider-relay/relayed-provider-child'
import type { PiRpcResolvedLaunch } from '../launch/rpc-launch-resolution'
import {
  PI_BACKGROUND_WORK_DIR_ENV,
  PI_BACKGROUND_WORK_STATUS_KEY
} from '../background-work/rpc-background-work-bridge-source'
import {
  piBackgroundWorkProbesDir,
  trackPiProbeFolder
} from '../background-work/rpc-background-work-bridge'
import {
  PI_RPC_BACKGROUND_COMMANDS_CHANNEL,
  PI_RPC_SUBAGENTS_CHANNEL
} from '../rpc-child-work-roster'
import { PI_RELAY_WORK_MARKERS } from './pi-relay-markers'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

const PROBE_RE = /^[0-9]+-[A-Za-z0-9-]+$/
const KEEP_LINES = [
  PI_RPC_SUBAGENTS_CHANNEL.statusKey,
  PI_RPC_BACKGROUND_COMMANDS_CHANNEL.statusKey,
  PI_BACKGROUND_WORK_STATUS_KEY
].map((k) => `"statusKey":"${k}"`)

export type PiRelayedProcess = RelayedProviderProcess & {
  readonly agentExited: boolean
  readonly probeDirectory: string | null
  freshOwed: boolean
  setReplyPrefix: (prefix: string) => void
}

export const keptPiStartTime =
  (relayed: PiRelayedProcess | null, read = readProcessStartTimeMs) =>
  async (pid: number): Promise<number | null> =>
    relayed?.agentExited ? 0 : await read(pid)

export async function releaseUnusedPiRelay(
  relayed: (RelayedProviderProcess & { probeDirectory?: string | null }) | null,
  probeDir = relayed?.probeDirectory ?? null
): Promise<void> {
  if (!relayed) {
    return
  }
  trackPiProbeFolder(probeDir, false)
  const closed = await relayed.managed.close().catch(() => null)
  if (closed?.root === 'exited' && probeDir) {
    await rm(probeDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

export async function preparePiRelayOrAdmit(
  deps: { openConnection?: unknown; managedExtensionsEnabled?: () => boolean },
  input: Pick<StructuredAgentSessionAcquireInput, 'identity'>,
  launch: PiRpcResolvedLaunch & { release?: () => Promise<void> },
  spec: ProviderProcessLaunch,
  signal: AbortSignal
): Promise<{ relayed: PiRelayedProcess | null; releaseAdmission?: () => void }> {
  const managedExtensionsEnabled = deps.managedExtensionsEnabled?.() === true
  const opts = { acquire: input, abandoned: () => signal.aborted, managedExtensionsEnabled }
  const relayed = deps.openConnection ? null : await launchRelayedPiAgent(opts, launch, spec)
  if (relayed) {
    return { relayed }
  }
  const releaseAdmission = await directProviderSpawnAdmission()?.()
  if (signal.aborted) {
    releaseAdmission?.()
    throw new AgentSessionPreSpawnError(new Error('Pi closed while starting'))
  }
  return { relayed: null, releaseAdmission }
}

export const piLaunchKey = (l: PiRpcResolvedLaunch, managedExt = false): string => {
  const { command, prefixArgs, extraArgs, tools, skillDirs, instructionsFile, cwd, botTools } = l
  const data = [command, prefixArgs, extraArgs, tools, skillDirs, instructionsFile, cwd]
  const raw = JSON.stringify([
    ...data,
    botTools?.servers,
    managedExt,
    Boolean(l.backgroundCompactionExtension),
    ...(l.rosterExtension ? ['roster'] : []),
    // A host without question cards must not keep a child that was promised them.
    'question-card'
  ])
  return createHash('sha256').update(raw).digest('hex').slice(0, 24)
}
const launchNote = (key: string, folder: string | null): string =>
  folder && PROBE_RE.test(folder) && key.length + folder.length + 5 <= 128
    ? `k=${key} p=${folder}`
    : `k=${key}`
export function parsePiLaunchNote(note: string | undefined) {
  const words = note?.split(' ') ?? []
  const k = words.find((w) => w.startsWith('k=') && w.length > 2)?.slice(2) ?? null
  const p = words.find((w) => w.startsWith('p=') && PROBE_RE.test(w.slice(2)))?.slice(2) ?? null
  return { key: k, probeFolder: p }
}
export function isOwnPiReply(line: string, prefix: string | null): boolean {
  if (!prefix || !line.includes(prefix)) {
    return false
  }
  try {
    const p: unknown = JSON.parse(line)
    const id = isPlainRecord(p) && p.type === 'response' && typeof p.id === 'string' ? p.id : ''
    return id.startsWith(`orca-${prefix}-`) || id.startsWith(`orca-optional-${prefix}-`)
  } catch {
    return false
  }
}

export function feedKeptPiLines(
  child: RelayedProviderChild,
  receive: (frame: JsonlRpcRecord) => void
): void {
  for (const { seq } of [...(child.attachResult?.kept ?? [])].sort((a, b) => a.seq - b.seq)) {
    if (seq > child.attachedFrom) {
      continue
    }
    for (const line of child.kept.at(seq)) {
      try {
        const p: unknown = JSON.parse(line)
        if (isPlainRecord(p) && p.type === 'extension_ui_request' && p.method === 'setStatus') {
          receive({ ...p, type: 'extension_ui_request' })
        }
      } catch {
        // Drop malformed kept status lines.
      }
    }
  }
  child.kept.drop()
}

export async function launchRelayedPiAgent(
  input: {
    acquire: Pick<StructuredAgentSessionAcquireInput, 'identity'>
    abandoned: () => boolean
    managedExtensionsEnabled?: boolean
  },
  launch: PiRpcResolvedLaunch & { release?: () => Promise<void> },
  processLaunch: ProviderProcessLaunch
): Promise<PiRelayedProcess | null> {
  const refuse = async (error: unknown): Promise<never> => {
    await launch.release?.().catch(() => undefined)
    throw new AgentSessionPreSpawnError(error)
  }
  const launchKey = piLaunchKey(launch, input.managedExtensionsEnabled === true)
  const bgDir = launch.backgroundWork?.directory ?? null
  let probeDir = bgDir
  const note = launchNote(launchKey, bgDir ? basename(bgDir) : null)
  const keep: ProviderRelayKeepSpec = { answers: [], lines: [...KEEP_LINES], outstanding: [], note }
  let replyPrefix: string | null = null
  const relay: ProviderRelayLaunch = {
    chatKey: input.acquire.identity.sessionId,
    markers: PI_RELAY_WORK_MARKERS,
    exclusive: true,
    keep,
    passWhileHeld: (line) => isOwnPiReply(line, replyPrefix),
    beforeSpawn: async (spec, daemon) => {
      if (daemon.providerRelayTypedDialogs !== true) {
        return null
      }
      if (!bgDir || !Number.isInteger(daemon.pid) || daemon.pid <= 0) {
        return spec
      }
      const base = basename(bgDir)
      const folder = base.includes('-') ? `${daemon.pid}${base.slice(base.indexOf('-'))}` : ''
      if (!PROBE_RE.test(folder)) {
        return spec
      }
      probeDir = join(dirname(bgDir), folder)
      keep.note = launchNote(launchKey, folder)
      return { ...spec, env: { ...spec.env, [PI_BACKGROUND_WORK_DIR_ENV]: probeDir } }
    }
  }
  const relayed = await launchRelayedProviderProcess(processLaunch, relay).catch(refuse)
  if (!relayed) {
    return null
  }
  const agentExited = (relayed.child.exited ?? relayed.child.attachResult?.exit ?? null) !== null
  const prev = launch.previous?.handle
  if (relayed.reattached) {
    if (agentExited && (prev?.transport !== 'jsonl-rpc' || prev.agent !== 'pi')) {
      if (relayed.child.exited === null) {
        await relayed.managed.close().catch(() => undefined)
      }
      return refuse(new Error('agent_kept_running_unrestorable'))
    }
    await launch.release?.().catch(() => undefined)
  }
  const { key, probeFolder } = parsePiLaunchNote(relayed.child.attachResult?.launchNote)
  const probes = bgDir ? dirname(bgDir) : piBackgroundWorkProbesDir()
  const dir = probes && probeFolder ? join(probes, probeFolder) : null
  const probeDirectory = relayed.reattached ? dir : probeDir
  if (input.abandoned()) {
    await releaseUnusedPiRelay(relayed, probeDirectory)
    throw new AgentSessionPreSpawnError(new Error('Pi closed while starting'))
  }
  trackPiProbeFolder(probeDirectory, true)
  const freshOwed = relayed.reattached && (key !== launchKey || launch.forkFile !== undefined)
  const setReplyPrefix = (p: string) => void (replyPrefix = p)
  return { ...relayed, agentExited, probeDirectory, freshOwed, setReplyPrefix }
}
