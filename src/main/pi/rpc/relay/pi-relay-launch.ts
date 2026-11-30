import { rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import {
  launchRelayedProviderProcess,
  type ProviderRelayLaunch,
  type RelayedProviderProcess
} from '../../../provider-relay/app-provider-relays'
import { providerRelayRoute } from '../../../provider-relay/provider-relay-route'
import type { ProviderProcessLaunch } from '../../../provider-process/provider-process-launch'
import { AgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { isJsonlRpcReplyInScope, jsonlRpcIdScope } from '../../../jsonl-rpc/peer-request-ids'
import { PI_RELAY_WORK_MARKERS, piRelayKeep } from './pi-relay-markers'
import type { PiRpcResolvedLaunch } from '../launch/rpc-launch-resolution'
import { buildPiRpcLaunch } from '../launch/rpc-launch'
import { piRelayBackgroundWork } from './pi-relay-background-folder'
import { PI_RPC_PEER_OPTIONS } from '../prompts/rpc-prompt'
import {
  relayedKeptLaunchOutgrown,
  type RelayedKeptLaunchOutgrown
} from '../../../provider-relay/relayed-provider-replay-settle'
import { piRelayToolsKey } from './pi-relay-kept-tools'

/** A Pi agent running under the terminal daemon, as this app reached it. */
export type PiRelayedRun = {
  relayed: RelayedProviderProcess
  /** The generation of the app run that started the agent: its dialogs' rows keep this scope. */
  processGeneration: string
  /** The background-work folder the agent was started with; null when it has none. */
  backgroundDirectory: string | null
  /** This app's request id scope; only its own answers pass a reattach's hold. */
  idScope: string
  /** Lets the held output through, in order, once the chat can take it. */
  releaseOutput: () => void
  /** The line being read is from the reattach's replay, or came before Pi's `get_state` answer
   *  counted its still-queued prompts: an earlier app's prompts wrote it. */
  replayed: () => boolean
  /** A kept Pi launched with other bot tools than this launch's is replaced (see the adapter's). */
  launchOutgrown: RelayedKeptLaunchOutgrown
}

/** The launch's generation, its background folder and its bot tools' key. */
type PiRelayNote = { g: string; b?: string; t?: string }

function readNote(note: string | undefined): PiRelayNote | null {
  try {
    const parsed: unknown = note === undefined ? null : JSON.parse(note)
    if (typeof parsed !== 'object' || parsed === null || !('g' in parsed)) {
      return null
    }
    const b = 'b' in parsed && typeof parsed.b === 'string' ? parsed.b : undefined
    const t = 't' in parsed && typeof parsed.t === 'string' ? parsed.t : undefined
    return typeof parsed.g === 'string'
      ? { g: parsed.g, ...(b ? { b } : {}), ...(t ? { t } : {}) }
      : null
  } catch {
    return null
  }
}

/**
 * Starts a chat's Pi under the terminal daemon, or reattaches the one it kept running, so it
 * outlives a restart. Null: relaying isn't available here, and the caller spawns Pi as today.
 * Tools that end with this app (`appBoundGrants`) only ever reattach a kept agent.
 */
async function launchRelayedPi(
  chatKey: string,
  resolved: Pick<PiRpcResolvedLaunch, 'backgroundWork' | 'appBoundGrants' | 'botTools'>,
  launch: ProviderProcessLaunch,
  generation: string
): Promise<PiRelayedRun | null> {
  const input = {
    chatKey,
    launch,
    generation,
    backgroundDirectory: resolved.backgroundWork?.directory ?? null,
    appBound: resolved.appBoundGrants === true
  }
  const route = providerRelayRoute()
  if (!route) {
    return null
  }
  // Any daemon that kept a Pi already holds its dialogs, so a reattach is always asked for.
  const spawns = !input.appBound && (await piRelaySpawns())
  const idScope = jsonlRpcIdScope()
  let holding = true
  // Startup's first request is `get_state`: prompts echoed before its answer are not in its count.
  let stateAnsweredAt = 0
  const toolsKey = await piRelayToolsKey(resolved.botTools?.servers)
  const note: PiRelayNote = {
    g: input.generation,
    ...(input.backgroundDirectory ? { b: basename(input.backgroundDirectory) } : {}),
    ...(toolsKey ? { t: toolsKey } : {})
  }
  const relay: ProviderRelayLaunch = {
    chatKey: input.chatKey,
    markers: PI_RELAY_WORK_MARKERS,
    keep: piRelayKeep(JSON.stringify(note)),
    passWhileHeld: (line, seq) => {
      const passes = holding && isJsonlRpcReplyInScope(idScope, line)
      if (passes && stateAnsweredAt === 0 && seq !== null) {
        stateAnsweredAt = seq
      }
      return passes
    },
    maxLineChars: PI_RPC_PEER_OPTIONS.maxLineBytes,
    uncertainSpawnFails: true,
    ...(spawns ? {} : { only: 'reattach' as const })
  }
  const relayed = await launchRelayedProviderProcess(input.launch, relay).catch(
    (error: unknown) => {
      throw new AgentSessionPreSpawnError(error)
    }
  )
  if (!relayed) {
    return null
  }
  const kept = relayed.reattached ? readNote(relayed.child.attachResult?.launchNote) : null
  const folder = relayed.reattached ? kept?.b : note.b
  return {
    relayed,
    processGeneration: kept?.g ?? input.generation,
    backgroundDirectory:
      folder && input.backgroundDirectory ? join(dirname(input.backgroundDirectory), folder) : null,
    idScope,
    replayed: () => {
      const seq = relayed.child.stdout.relayRecords.seq?.() ?? null
      const through = Math.max(relayed.child.attachResult?.replayThroughSeq ?? 0, stateAnsweredAt)
      return relayed.reattached && seq !== null && seq <= through
    },
    launchOutgrown: relayedKeptLaunchOutgrown(
      relayed.child,
      relayed.reattached && (!toolsKey || kept?.t !== toolsKey)
    ),
    releaseOutput: () => {
      // From here the agent's own order holds: an answer to a later request follows the replay.
      holding = false
      relayed.child.releaseOutput()
    }
  }
}

/**
 * The child's launch, started under the terminal daemon where it can be kept (a kept agent's
 * bridge folder is named apart, so no app run's exit reclaims it); `relayed` null spawns it here.
 * `relays` false: a test's own connection runs it.
 */
/** Only a daemon that holds Pi's dialogs apart from its notices may start one; bot tools are
 *  served through the daemon only for a Pi it starts. */
export async function piRelaySpawns(): Promise<boolean> {
  const current = await providerRelayRoute()
    ?.current()
    .catch(() => null)
  return current?.getDaemonIdentity()?.providerRelayDialogs === true
}

/** What a kept agent's turns need: its messages' scope and replay, and this app's id scope. */
export function piRelayedTurnDeps(relayed: PiRelayedRun) {
  return {
    messageScope: relayed.processGeneration,
    replays: true,
    replyScope: relayed.idScope,
    replayed: relayed.replayed
  }
}

export async function preparePiLaunch(
  chatKey: string,
  resolved: PiRpcResolvedLaunch,
  generation: string,
  signal: AbortSignal,
  { relays }: { relays: boolean }
): Promise<{
  launch: PiRpcResolvedLaunch
  spec: ProviderProcessLaunch
  relayed: PiRelayedRun | null
}> {
  const launch = relays ? piRelayBackgroundWork(resolved) : resolved
  const spec = buildPiRpcLaunch(launch)
  const relayed = relays ? await launchRelayedPi(chatKey, launch, spec, generation) : null
  if (signal.aborted) {
    // The chat closed meanwhile: its agent ends here (during quit, a kept one goes back instead),
    // and no session is left to remove its bridge folder.
    const folder = relayed?.backgroundDirectory
    void relayed?.relayed.managed
      .close()
      .then(() => {
        if (folder && relayed?.relayed.child.handedOff !== true) {
          return rm(folder, { recursive: true, force: true })
        }
        return undefined
      })
      .catch(() => undefined)
    throw new AgentSessionPreSpawnError(new Error('Pi closed while starting'))
  }
  return { launch, spec, relayed }
}
