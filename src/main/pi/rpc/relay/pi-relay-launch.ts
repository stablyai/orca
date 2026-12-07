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
import { trackPiProbeFolder } from '../background-work/rpc-background-work-bridge'
import {
  PI_RPC_BACKGROUND_COMMANDS_CHANNEL,
  PI_RPC_SUBAGENTS_CHANNEL
} from '../rpc-child-work-roster'
import { PI_RELAY_WORK_MARKERS } from './pi-relay-markers'

const PROBE_RE = /^[0-9]+-[A-Za-z0-9-]+$/
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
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
  probeDir?: string | null
): Promise<void> {
  if (!relayed) {
    return
  }
  const dir = probeDir ?? (relayed.reattached ? null : (relayed.probeDirectory ?? null))
  trackPiProbeFolder(dir, false)
  const closed = await relayed.managed.close().catch(() => null)
  if (closed?.root === 'exited' && dir) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}

export async function preparePiRelayOrAdmit(
  deps: { openConnection?: unknown; managedExtensionsEnabled?: () => boolean },
  input: Pick<StructuredAgentSessionAcquireInput, 'identity'>,
  launch: PiRpcResolvedLaunch & { release?: () => Promise<void> },
  spec: ProviderProcessLaunch,
  signal: AbortSignal
): Promise<{ relayed: PiRelayedProcess | null; releaseAdmission?: () => void }> {
  const relayed = deps.openConnection
    ? null
    : await launchRelayedPiAgent(
        {
          acquire: input,
          abandoned: () => signal.aborted,
          managedExtensionsEnabled: deps.managedExtensionsEnabled?.() === true
        },
        launch,
        spec
      )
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
  const { command, prefixArgs, extraArgs, tools, skillDirs, instructionsFile, cwd } = l
  const data = [command, prefixArgs, extraArgs, tools, skillDirs, instructionsFile, cwd]
  return createHash('sha256')
    .update(JSON.stringify([...data, l.botTools?.servers, managedExt]))
    .digest('hex')
    .slice(0, 24)
}

const launchNote = (key: string, folder: string | null): string =>
  folder && PROBE_RE.test(folder) && key.length + folder.length + 5 <= 128
    ? `k=${key} p=${folder}`
    : `k=${key}`

export function parsePiLaunchNote(note: string | undefined) {
  const words = note?.split(' ') ?? []
  const p = words.find((w) => w.startsWith('p=') && PROBE_RE.test(w.slice(2)))?.slice(2) ?? null
  return {
    key: words.find((w) => w.startsWith('k=') && w.length > 2)?.slice(2) ?? null,
    probeFolder: p
  }
}

export function isOwnPiReply(line: string, prefix: string | null): boolean {
  if (!prefix || !line.includes(prefix)) {
    return false
  }
  try {
    const p: unknown = JSON.parse(line)
    return (
      isObj(p) &&
      p.type === 'response' &&
      typeof p.id === 'string' &&
      (p.id.startsWith(`orca-${prefix}-`) || p.id.startsWith(`orca-optional-${prefix}-`))
    )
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
        if (isObj(p) && p.type === 'extension_ui_request' && p.method === 'setStatus') {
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
  const keep: ProviderRelayKeepSpec = {
    answers: [],
    lines: [...KEEP_LINES],
    outstanding: [],
    note: launchNote(launchKey, bgDir ? basename(bgDir) : null)
  }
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
  if (input.abandoned()) {
    await releaseUnusedPiRelay(relayed, relayed.reattached ? null : probeDir)
    throw new AgentSessionPreSpawnError(new Error('Pi closed while starting'))
  }
  const { key, probeFolder } = parsePiLaunchNote(relayed.child.attachResult?.launchNote)
  const dir = bgDir && probeFolder ? join(dirname(bgDir), probeFolder) : null
  const probeDirectory = relayed.reattached ? dir : probeDir
  trackPiProbeFolder(probeDirectory, true)
  const freshOwed = relayed.reattached && (key !== launchKey || launch.forkFile !== undefined)
  return {
    ...relayed,
    agentExited,
    probeDirectory,
    freshOwed,
    setReplyPrefix: (p) => {
      replyPrefix = p
    }
  }
}
