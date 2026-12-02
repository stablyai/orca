import { DELEGATED_PHONE_SERVER_OFFER_METHOD } from '../../../shared/remote-runtime/pairing/delegated-phone-server-offer-contract'
import type { MobilePairingConnectionMode } from '../../../shared/remote-runtime/pairing/mobile-pairing-connection-mode'
import {
  BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY,
  BROWSER_SCREENCAST_RUNTIME_CAPABILITY
} from '../../../shared/browser/runtime/browser-runtime-capabilities'
import {
  COMPRESSED_FRAMES_CLIENT_CAPABILITY,
  compressedFramesDisabled
} from '../../../shared/remote-runtime/e2ee/paired-e2ee-compressed-frame'
import { RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY } from '../../../shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import { RUNTIME_COMMIT_MESSAGE_HOST_KEY_PREFIX } from '../../../shared/source-control/ai/generation/commit-message-host-key'
import {
  pickCommitMessageGenerationSettings,
  type CommitMessageGenerationSettings
} from '../../../shared/source-control/ai/generation/commit-message-generation-settings'
import {
  readTerminalStreamFrameId,
  writeTerminalStreamFrameId
} from '../../../shared/terminal/stream/terminal-stream-protocol'

const STRIPPED_ENVELOPE_FIELDS = new Set(['deviceToken', 'executionHost'])

// Swap every desktop-token occurrence, including composite subscription ids; field lists silently rot.
export function rewriteRelayedPhoneRequest(
  frame: string,
  phoneDesktopToken: string,
  phoneHostToken: string,
  requestId?: string
): string {
  const parsed: unknown = JSON.parse(frame.split(phoneDesktopToken).join(phoneHostToken))
  if (!isRecord(parsed)) {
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
export function relayedPhoneCapabilities(capabilities: readonly string[]): readonly string[] {
  const withoutStagedReply = capabilities.filter(
    (capability) => capability !== RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY
  )
  const withCompression = compressedFramesDisabled()
    ? withoutStagedReply.filter((capability) => capability !== COMPRESSED_FRAMES_CLIENT_CAPABILITY)
    : withoutStagedReply.includes(COMPRESSED_FRAMES_CLIENT_CAPABILITY)
      ? withoutStagedReply
      : [...withoutStagedReply, COMPRESSED_FRAMES_CLIENT_CAPABILITY]
  return withCompression.includes(BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY)
    ? withCompression
    : [...withCompression, BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY]
}

export function declareRelayedPhoneCapabilities(frame: string): string {
  const parsed: unknown = JSON.parse(frame)
  const params = isRecord(parsed) ? parsed.params : undefined
  if (!isRecord(parsed) || !isRecord(params) || !Array.isArray(params.clientCapabilities)) {
    return frame
  }
  const clientCapabilities = params.clientCapabilities.filter(
    (capability): capability is string => typeof capability === 'string'
  )
  return JSON.stringify({
    ...parsed,
    params: { ...params, clientCapabilities: relayedPhoneCapabilities(clientCapabilities) }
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
  if (!isRecord(parsed) || !isRecord(parsed.params)) {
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
export function withRelayedSourceControlAiSettings(
  frame: string,
  method: string,
  environmentId: string,
  desktopSettings: () => CommitMessageGenerationSettings
): string {
  if (!GENERATION_OPERATIONS_BY_METHOD.has(method)) {
    return frame
  }
  const parsed: unknown = JSON.parse(frame)
  if (!isRecord(parsed) || !isRecord(parsed.params)) {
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
export function withRelayedPhoneConnectionMode(
  frame: string,
  method: string,
  connectionMode: () => MobilePairingConnectionMode
): string {
  if (method !== DELEGATED_PHONE_SERVER_OFFER_METHOD) {
    return frame
  }
  const parsed: unknown = JSON.parse(frame)
  if (!isRecord(parsed)) {
    return frame
  }
  const params = isRecord(parsed.params) ? parsed.params : {}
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

/** Renumber host stream ids: each host starts at 1, but the phone routes all binary frames on one socket. */
export class RelayedPhoneReplies {
  // Relay-owned requests have no phone awaiting their replies.
  private readonly openRequests = new Map<
    string,
    {
      hostStreamIds: number[]
      swallow: boolean
      browserScreencast?: () => boolean
      settle?: (reply: unknown) => void
      cancel?: () => void
    }
  >()
  private readonly desktopStreamIds = new Map<number, number>()

  constructor(private readonly allocateStreamId: () => number) {}

  noteForwarded(
    requestId: string,
    options: { swallowReplies?: boolean; browserScreencast?: () => boolean } = {}
  ): void {
    this.openRequests.set(requestId, {
      hostStreamIds: [],
      swallow: options.swallowReplies === true,
      browserScreencast: options.browserScreencast
    })
  }

  request(id: string, send: () => boolean, timeoutMs: number): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.openRequests.delete(id)
        reject(new Error('Timed out confirming the executing Orca server.'))
      }, timeoutMs)
      this.openRequests.set(id, {
        hostStreamIds: [],
        swallow: true,
        settle: (reply) => {
          clearTimeout(timer)
          resolve(reply)
        },
        cancel: () => {
          clearTimeout(timer)
          reject(new Error('The executing Orca server connection changed.'))
        }
      })
      try {
        if (!send()) {
          this.openRequests.get(id)?.cancel?.()
          this.openRequests.delete(id)
        }
      } catch (error) {
        clearTimeout(timer)
        this.openRequests.delete(id)
        reject(error)
      }
    })
  }

  takeOpenRequestIds(): string[] {
    const ids = [...this.openRequests].filter(([, open]) => !open.swallow).map(([id]) => id)
    for (const open of this.openRequests.values()) {
      open.cancel?.()
    }
    this.openRequests.clear()
    this.desktopStreamIds.clear()
    return ids
  }

  /** Return the phone frame, or null to drop it. */
  text(plaintext: string): string | null {
    let parsed: unknown
    try {
      parsed = JSON.parse(plaintext)
    } catch {
      return plaintext
    }
    if (!isRecord(parsed) || typeof parsed.id !== 'string') {
      return plaintext
    }
    const open = this.openRequests.get(parsed.id)
    open?.settle?.(parsed)
    const result = parsed.result
    let rewritten = false
    if (
      open?.browserScreencast?.() &&
      parsed.ok === true &&
      isRecord(result) &&
      Array.isArray(result.capabilities) &&
      !result.capabilities.includes(BROWSER_SCREENCAST_RUNTIME_CAPABILITY)
    ) {
      result.capabilities = [...result.capabilities, BROWSER_SCREENCAST_RUNTIME_CAPABILITY]
      rewritten = true
    }
    if (open && isRecord(result) && typeof result.streamId === 'number') {
      result.streamId = this.desktopStreamId(result.streamId, open.hostStreamIds)
      rewritten = true
    }
    // Unsubscribe sends no end; cap retained streams until link closure.
    if (open && (parsed.streaming !== true || (isRecord(result) && result.type === 'end'))) {
      this.finish(parsed.id, open.hostStreamIds)
    }
    if (open?.swallow) {
      return null
    }
    return rewritten ? JSON.stringify(parsed) : plaintext
  }

  /** Drop terminal frames for streams never announced to the phone. */
  binary(bytes: Uint8Array<ArrayBufferLike>): Uint8Array<ArrayBufferLike> | null {
    const hostStreamId = readTerminalStreamFrameId(bytes)
    if (hostStreamId === null) {
      return bytes
    }
    const desktopStreamId = this.desktopStreamIds.get(hostStreamId)
    if (desktopStreamId === undefined) {
      return null
    }
    writeTerminalStreamFrameId(bytes, desktopStreamId)
    return bytes
  }

  private desktopStreamId(hostStreamId: number, requestStreamIds: number[]): number {
    const known = this.desktopStreamIds.get(hostStreamId)
    if (known !== undefined) {
      return known
    }
    const allocated = this.allocateStreamId()
    this.desktopStreamIds.set(hostStreamId, allocated)
    requestStreamIds.push(hostStreamId)
    return allocated
  }

  private finish(requestId: string, hostStreamIds: number[]): void {
    this.openRequests.delete(requestId)
    for (const hostStreamId of hostStreamIds) {
      this.desktopStreamIds.delete(hostStreamId)
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
