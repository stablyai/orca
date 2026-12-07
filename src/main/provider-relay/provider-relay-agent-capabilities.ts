import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import { touchBoundedEntry } from './provider-relay-listing-epochs'
import {
  registerSharedProviderRelayAgent,
  type SharedProviderRelayAgent
} from './provider-relay-shared-agents'

const MAX_OBSERVED_OUTPUT_ENDED = 2_048
/** Relays on a daemon start for which this app observed `relayExit`, proving stdout finished draining. */
const observedOutputEnded = new Map<string, true>()

const outputEndedKey = (daemonInstance: string, relayId: string): string =>
  `${daemonInstance}\0${relayId}`

export function noteProviderRelayOutputEnded(daemonInstance: string, relayId: string): void {
  touchBoundedEntry(
    observedOutputEnded,
    outputEndedKey(daemonInstance, relayId),
    true,
    MAX_OBSERVED_OUTPUT_ENDED
  )
}

export function forgetProviderRelayOutputEnded(daemonInstance: string, relayId: string): void {
  observedOutputEnded.delete(outputEndedKey(daemonInstance, relayId))
}

function providerRelayOutputEndedObserved(daemonInstance: string, relayId: string): boolean {
  return observedOutputEnded.has(outputEndedKey(daemonInstance, relayId))
}

/** Agent integrations this build can reattach; a relay of any other is ended at launch. */
const reattachableAgents = new Set<string>()

/** Integrations whose open works on an ended agent: handed one once, to show its unread output. */
const opensEndedAgents = new Set<string>()

/** Chat providers (record `provider`) whose agent can be kept: only their chats wait on a listing. */
const keepableProviders = new Set<string>()

export function registerReattachableProviderRelayAgent(
  agent: string,
  options: {
    opensEnded?: boolean
    provider?: string
    /** One agent serves many chats; it hears a chat (deleted) that no longer wants its part. */
    shared?: SharedProviderRelayAgent
  } = {}
): void {
  reattachableAgents.add(agent)
  if (options.provider) {
    keepableProviders.add(options.provider)
  }
  if (options.opensEnded) {
    opensEndedAgents.add(agent)
  }
  if (options.shared) {
    registerSharedProviderRelayAgent(agent, options.shared)
  }
}

/** Output the agent printed that no app took. */
export function keptProviderRelayUnread(info: ProviderRelayInfo): boolean {
  return info.nextSeq - 1 > info.ackedSeq
}

export function providerRelayAgentReattachable(agent: string): boolean {
  return reattachableAgents.has(agent)
}

export function providerRelayAgentOpensEnded(agent: string | null): boolean {
  return agent !== null && opensEndedAgents.has(agent)
}

/** Only a local chat of a keepable provider that had an agent at its last run can have one kept. */
export function providerRelayMayKeep(provider: string, ownerOnLocalHost: boolean): boolean {
  return ownerOnLocalHost && keepableProviders.has(provider)
}

/**
 * Its agent still runs, or ended with unread output its integration can open an ended agent to
 * show. Any other ended agent can't answer a reattach's open: its chat recovers as ended.
 */
export function keptProviderRelayOutstanding(info: ProviderRelayInfo): boolean {
  return (
    info.exit === null ||
    info.treeCloseUnproven === true ||
    (providerRelayAgentOpensEnded(info.agent) && keptProviderRelayUnread(info))
  )
}

/** Live, or ended for an opensEnded integration while unread output exists or stdout is still draining. */
export function keptProviderRelayAttachable(
  info: ProviderRelayInfo,
  reportsOutputEnded = true,
  daemonInstance?: string
): info is ProviderRelayInfo & { pid: number } {
  // Pre-outputEnded daemons only send `relayExit` after stdout drains; keep attach semantics until observed.
  const outputEnded =
    info.outputEnded === true ||
    (!reportsOutputEnded &&
      daemonInstance !== undefined &&
      providerRelayOutputEndedObserved(daemonInstance, info.relayId))
  return (
    info.pid !== null &&
    (info.exit === null ||
      (providerRelayAgentOpensEnded(info.agent) && (keptProviderRelayUnread(info) || !outputEnded)))
  )
}
