import { DELEGATED_PHONE_SERVER_OFFER_METHOD } from '../../../shared/remote-runtime/pairing/delegated-phone-server-offer-contract'
import type { MobilePairingConnectionMode } from '../../../shared/remote-runtime/pairing/mobile-pairing-connection-mode'
import { BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY } from '../../../shared/browser/runtime/browser-runtime-capabilities'
import {
  COMPRESSED_FRAMES_CLIENT_CAPABILITY,
  compressedFramesDisabled
} from '../../../shared/remote-runtime/e2ee/paired-e2ee-compressed-frame'
import { PACED_FRAMES_CLIENT_CAPABILITY } from '../../../shared/remote-runtime/e2ee/paired-e2ee-paced-frame'
import { AGENT_CLI_UPDATE_FINISH_EVENT_CLIENT_CAPABILITY } from '../../../shared/agent-launch/installation/agent-cli-update'
import { RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY } from '../../../shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import { IDLE_PASSIVE_CONTROL_CLIENT_CAPABILITY } from '../../../shared/remote-runtime/protocol/orcad-runtime-capabilities'
import { RUNTIME_COMMIT_MESSAGE_HOST_KEY_PREFIX } from '../../../shared/source-control/ai/generation/commit-message-host-key'
import {
  pickCommitMessageGenerationSettings,
  type CommitMessageGenerationSettings
} from '../../../shared/source-control/ai/generation/commit-message-generation-settings'
import { isPlainRecord } from '../../../shared/validation/plain-record'

export { RelayedPhoneReplies } from './relayed-phone-replies'

const STRIPPED_ENVELOPE_FIELDS = new Set([
  'deviceToken',
  'executionHost',
  'expectedPeerFingerprint',
  'skipBrowserHost',
  'personAsked'
])

// Swap every desktop-token occurrence, including composite subscription ids; field lists silently rot.
export function rewriteRelayedPhoneRequest(
  frame: string,
  phoneDesktopToken: string,
  phoneHostToken: string,
  requestId?: string
): string {
  const parsed: unknown = JSON.parse(frame.split(phoneDesktopToken).join(phoneHostToken))
  if (!isPlainRecord(parsed)) {
    throw new Error('relayed_phone_frame_not_an_object')
  }
  // Socket authentication owns host identity; routing targets belong only to the desktop.
  const forwarded = Object.fromEntries(
    Object.entries(parsed).filter(([field]) => !STRIPPED_ENVELOPE_FIELDS.has(field))
  )
  return JSON.stringify(requestId === undefined ? forwarded : { ...forwarded, id: requestId })
}

// Servers expose client-placed tabs only with this capability; mobile scope still cannot host them.
// The passthrough socket inflates compressed v2 frames before rewriting, so the server->desktop hop stays compressed.
// Strip rpc.staged-reply.v1: MobileDesktopRelay does not route rpc.readStagedReply back to execution servers.
// Strip agent-cli-update.finish-event.v1: runtime.clientEvents.subscribe is desktop-local, so relayed phones
// never receive a remote server's agentCliUpdateFinished events.
// A relayed desktop/web client keeps exactly what it declares: the desktop app hosts client-placed
// pages itself, and a browser tab cannot, so the relay never claims hosting on its behalf.
export function relayedPhoneCapabilities(
  capabilities: readonly string[],
  addBrowserClientHost = true
): readonly string[] {
  const withoutUnrouted = capabilities.filter(
    (capability) =>
      capability !== RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY &&
      capability !== AGENT_CLI_UPDATE_FINISH_EVENT_CLIENT_CAPABILITY &&
      // The phone's own link, not this hop: the passthrough socket doesn't join parts.
      capability !== PACED_FRAMES_CLIENT_CAPABILITY
  )
  const withCompression = compressedFramesDisabled()
    ? withoutUnrouted.filter((capability) => capability !== COMPRESSED_FRAMES_CLIENT_CAPABILITY)
    : withoutUnrouted.includes(COMPRESSED_FRAMES_CLIENT_CAPABILITY)
      ? withoutUnrouted
      : [...withoutUnrouted, COMPRESSED_FRAMES_CLIENT_CAPABILITY]
  return !addBrowserClientHost || withCompression.includes(BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY)
    ? withCompression
    : [...withCompression, BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY]
}

/**
 * The capabilities a relayed link declares to the host. A paired desktop/web client relayed to this
 * desktop's WSL host is a control socket there, like the desktop's own: open, it doesn't hold the
 * host's idle stop, and its streams (client events) don't either; only the person's own requests
 * do. Otherwise a client that merely follows the host would keep its distro running for good.
 */
export function relayedLinkCapabilities(
  capabilities: readonly string[],
  delegatedScope: 'runtime' | undefined
): readonly string[] {
  if (delegatedScope !== 'runtime') {
    return relayedPhoneCapabilities(capabilities)
  }
  const relayed = relayedPhoneCapabilities(capabilities, false)
  return relayed.includes(IDLE_PASSIVE_CONTROL_CLIENT_CAPABILITY)
    ? relayed
    : [...relayed, IDLE_PASSIVE_CONTROL_CLIENT_CAPABILITY]
}

export function declareRelayedPhoneCapabilities(frame: string, delegatedScope?: 'runtime'): string {
  const parsed: unknown = JSON.parse(frame)
  const params = isPlainRecord(parsed) ? parsed.params : undefined
  if (
    !isPlainRecord(parsed) ||
    !isPlainRecord(params) ||
    !Array.isArray(params.clientCapabilities)
  ) {
    return frame
  }
  const clientCapabilities = params.clientCapabilities.filter(
    (capability): capability is string => typeof capability === 'string'
  )
  return JSON.stringify({
    ...parsed,
    params: {
      ...params,
      clientCapabilities: relayedLinkCapabilities(clientCapabilities, delegatedScope)
    }
  })
}

const LAUNCH_METHODS_READING_CHAT_DEFAULT = new Set(['agent.launch', 'agent.launchReplay'])

// The phone's own Chat or CLI pick wins, then the relaying desktop's default; older servers strip this additive field.
export function withRelayedLaunchChatDefault(
  frame: string,
  method: string,
  nativeChatDefaultFor: (agent: string) => boolean
): string {
  if (!LAUNCH_METHODS_READING_CHAT_DEFAULT.has(method)) {
    return frame
  }
  const parsed: unknown = JSON.parse(frame)
  if (!isPlainRecord(parsed) || !isPlainRecord(parsed.params)) {
    return frame
  }
  const agent = typeof parsed.params.agent === 'string' ? parsed.params.agent : ''
  const picked = parsed.params.nativeChatDefault
  return JSON.stringify({
    ...parsed,
    params: {
      ...parsed.params,
      nativeChatDefault: typeof picked === 'boolean' ? picked : nativeChatDefaultFor(agent)
    }
  })
}

const GENERATION_OPERATIONS_BY_METHOD = new Map<string, 'commitMessage' | 'pullRequest'>([
  ['git.generateCommitMessage', 'commitMessage'],
  ['git.generatePullRequestFields', 'pullRequest']
])

export function relayedSourceControlGenerationOperation(
  method: string
): 'commitMessage' | 'pullRequest' | undefined {
  return GENERATION_OPERATIONS_BY_METHOD.get(method)
}

// Desktop's own Source Control sends its settings to a server, so the phone through it gets the same agent.
// Antigravity frames stamped here are capability-checked before MobileDesktopRelay forwards them.
// Model discovery is left alone: the phone uses it for chats, which launch with the server's commands.
function withRelayedSourceControlAiSettings(
  frame: string,
  method: string,
  environmentId: string,
  desktopSettings: () => CommitMessageGenerationSettings
): string {
  if (!GENERATION_OPERATIONS_BY_METHOD.has(method)) {
    return frame
  }
  const parsed: unknown = JSON.parse(frame)
  if (!isPlainRecord(parsed) || !isPlainRecord(parsed.params)) {
    return frame
  }
  const stamped = {
    ...pickCommitMessageGenerationSettings(desktopSettings()),
    // The key desktop's own call uses, so the model picked for this server is the one used.
    commitMessageDiscoveryHostKey: `${RUNTIME_COMMIT_MESSAGE_HOST_KEY_PREFIX}${environmentId}`
  }
  // Fields the phone sent itself win.
  return JSON.stringify({ ...parsed, params: { ...stamped, ...parsed.params } })
}

// The phone's own pairing with this desktop decides whether its server pairing may use Relay.
function withRelayedPhoneConnectionMode(
  frame: string,
  method: string,
  connectionMode: () => MobilePairingConnectionMode
): string {
  if (method !== DELEGATED_PHONE_SERVER_OFFER_METHOD) {
    return frame
  }
  const parsed: unknown = JSON.parse(frame)
  if (!isPlainRecord(parsed)) {
    return frame
  }
  const params = isPlainRecord(parsed.params) ? parsed.params : {}
  // Overwrites any mode the phone sent: a local-only phone must not mint a Relay pairing.
  return JSON.stringify({ ...parsed, params: { ...params, connectionMode: connectionMode() } })
}

export type RelayedDesktopDefaults = {
  /** Whether this desktop's settings open `agent` as a chat. */
  nativeChatDefault: (agent: string) => boolean
  /** This desktop's Source Control AI settings, which its own calls to a server send. */
  sourceControlAiSettings: () => CommitMessageGenerationSettings
  /** How the relayed phone itself paired with this desktop. */
  phoneConnectionMode: (phoneDeviceId: string) => MobilePairingConnectionMode
}

/** Stamp the desktop's own defaults on a relayed frame, as its own calls to that server carry them. */
export function withRelayedDesktopDefaults(
  frame: string,
  method: string,
  environmentId: string,
  phoneDeviceId: string,
  desktop: RelayedDesktopDefaults
): string {
  return withRelayedPhoneConnectionMode(
    withRelayedSourceControlAiSettings(
      withRelayedLaunchChatDefault(frame, method, desktop.nativeChatDefault),
      method,
      environmentId,
      desktop.sourceControlAiSettings
    ),
    method,
    () => desktop.phoneConnectionMode(phoneDeviceId)
  )
}
