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
}

type PiRelayNote = { g: string; b?: string }

function readNote(note: string | undefined): PiRelayNote | null {
  try {
    const parsed: unknown = note === undefined ? null : JSON.parse(note)
    if (typeof parsed !== 'object' || parsed === null || !('g' in parsed)) {
      return null
    }
    const b = 'b' in parsed && typeof parsed.b === 'string' ? parsed.b : undefined
    return typeof parsed.g === 'string' ? { g: parsed.g, ...(b ? { b } : {}) } : null
  } catch {
    return null
  }
}

/**
 * Starts a chat's Pi under the terminal daemon, or reattaches the one it kept running, so it
 * outlives a restart. Null: relaying isn't available here, and the caller spawns Pi as today.
 * `appBound`: the launch's tools end with this app, so only a kept agent is reattached.
 */
export async function launchRelayedPi(input: {
  chatKey: string
  launch: ProviderProcessLaunch
  generation: string
  backgroundDirectory: string | null
  appBound: boolean
}): Promise<PiRelayedRun | null> {
  const route = providerRelayRoute()
  if (!route) {
    return null
  }
  // Only a daemon that holds Pi's dialogs apart from its notices may start one; any daemon that
  // kept one already does, so a reattach is always asked for.
  const current = await route.current().catch(() => null)
  const spawns = !input.appBound && current?.getDaemonIdentity()?.providerRelayDialogs === true
  const idScope = jsonlRpcIdScope()
  let holding = true
  const note: PiRelayNote = {
    g: input.generation,
    ...(input.backgroundDirectory ? { b: basename(input.backgroundDirectory) } : {})
  }
  const relay: ProviderRelayLaunch = {
    chatKey: input.chatKey,
    markers: PI_RELAY_WORK_MARKERS,
    keep: piRelayKeep(JSON.stringify(note)),
    passWhileHeld: (line) => holding && isJsonlRpcReplyInScope(idScope, line),
    ...(spawns ? {} : { only: 'reattach' as const })
  }
  const relayed = await launchRelayedProviderProcess(input.launch, relay).catch((error: unknown) => {
    throw new AgentSessionPreSpawnError(error)
  })
  if (!relayed) {
    return null
  }
  const kept = relayed.reattached ? readNote(relayed.child.attachResult?.launchNote) : null
  const folder = relayed.reattached ? kept?.b : note.b
  return {
    relayed,
    processGeneration: kept?.g ?? input.generation,
    backgroundDirectory:
      folder && input.backgroundDirectory
        ? join(dirname(input.backgroundDirectory), folder)
        : null,
    idScope,
    releaseOutput: () => {
      // From here the agent's own order holds: an answer to a later request follows the replay.
      holding = false
      relayed.child.releaseOutput()
    }
  }
}
