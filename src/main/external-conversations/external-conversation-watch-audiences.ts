import type {
  ConversationEvent,
  ConversationSnapshot,
  ConversationWatchListener
} from './external-conversation-events'
import type { ExternalConversationHost } from './external-conversation-host'
import { conversationId, type ConversationKey } from './external-conversation-types'
import { isLocalChatAppSource } from '#shared/connectors/chat-app-registry'
import { redactPostStrings } from '#shared/connectors/connector-post-redaction'

/** A local bridge's (Telegram, Feishu, iMessage) host for `seam.watch`: the bridge routes or masks
 *  each prompt by who raised it, as a cloud whose hello lists prompts.audience does. */
export function asLocalBridge(host: ExternalConversationHost): ExternalConversationHost {
  return { ...host, localBridge: true }
}

/** A local bridge's watch begun afresh, then its old one released (so the count never drops to none
 *  between): the new snapshot replays prompts pending for a client that had just connected. */
export function rewatchLocal(
  seam: {
    watch: (host: ExternalConversationHost, listener: ConversationWatchListener) => () => void
  },
  host: ExternalConversationHost,
  previous: (() => void) | null,
  listener: ConversationWatchListener
): () => void {
  const next = seam.watch(asLocalBridge(host), listener)
  previous?.()
  return next
}

/** Told only to a watch that routes prompts by who raised them: a prompt Orca raised, and the start
 *  and end of a turn its conversation didn't ask for but was shown for its prompt. */
function audienceOnly(event: ConversationEvent): boolean {
  return event.kind === 'prompt'
    ? event.prompt.raisedBy === 'orca'
    : (event.kind === 'turn-started' || event.kind === 'turn-ended') && event.adopted === true
}

/** A snapshot entry as a watch without the audience sees it: no Orca-raised prompt, and no state of
 *  a turn shown only for its prompt. */
function withoutAudienceOnly(entry: ConversationSnapshot['conversations'][number]) {
  const prompt = entry.prompt?.raisedBy === 'orca' ? null : entry.prompt
  // Heard by no one but a prompt's audience: such an entry's turn state is that adopted turn's.
  return entry.trace?.heard === 'none'
    ? { ...entry, prompt, working: false, turnId: null }
    : { ...entry, prompt }
}

/**
 * Who each watch tells prompts to. A local bridge always routes them by who raised them; the cloud
 * does when its hello says so. While any watch does, the seam shows conversations prompts of turns
 * they didn't ask for, and a watch that doesn't is never told of them.
 */
export class WatchAudiences {
  private local = 0
  // Each cloud watch's release, and whether it hears of a conversation.
  private readonly clouds = new Map<() => void, (key: ConversationKey) => boolean>()

  constructor(
    private readonly cloud: () => boolean,
    /** The account a conversation belongs to; undefined when it has none. */
    private readonly accountOf: (key: ConversationKey) => string | undefined = () => undefined
  ) {}

  readonly any = (): boolean => this.local > 0 || this.cloud()

  /** Whether a watch that hears of `key` is on: a local bridge takes none of the cloud's. */
  readonly takes = (key: ConversationKey): boolean =>
    isLocalChatAppSource(key.source)
      ? this.local > 0
      : [...this.clouds.values()].some((hears) => hears(key))

  /** A watch begun through `start`; `watched` runs once it has begun. */
  watch(
    host: ExternalConversationHost,
    listener: ConversationWatchListener,
    start: (listener: ConversationWatchListener) => () => void,
    watched?: () => void
  ): () => void {
    const release = this.begin(host, listener, start)
    watched?.()
    return release
  }

  private begin(
    host: ExternalConversationHost,
    listener: ConversationWatchListener,
    start: (listener: ConversationWatchListener) => () => void
  ): () => void {
    if (!host.localBridge) {
      // Its own chats deleted while it listens: an end still being read is told, as before.
      const gone = new Set<string>()
      const hears = (key: ConversationKey) => {
        const account =
          this.accountOf(key) ?? (gone.has(conversationId(key)) ? host.account : undefined)
        return !host.account || account === host.account
      }
      const stop = start((told) => {
        if (told.kind === 'unlinked' && told.account === host.account) {
          gone.add(conversationId(told.conversation))
        }
        if (told.kind !== 'snapshot' && !hears(told.conversation)) {
          return
        }
        const event =
          told.kind === 'snapshot'
            ? { ...told, conversations: told.conversations.filter((c) => hears(c.conversation)) }
            : told
        if (this.cloud()) {
          listener(event)
        } else if (event.kind === 'snapshot') {
          listener({ ...event, conversations: event.conversations.map(withoutAudienceOnly) })
        } else if (!audienceOnly(event)) {
          listener(event)
        }
      })
      const release = () => {
        this.clouds.delete(release)
        stop()
      }
      this.clouds.set(release, hears)
      return release
    }
    // Counted before the watch's snapshot, which reads it.
    this.local += 1
    let release: (() => void) | null = null
    try {
      release = start(standingPrompts((event) => listener(redactPostStrings(event))))
    } finally {
      if (!release) {
        this.local -= 1
      }
    }
    return () => {
      if (release) {
        this.local -= 1
      }
      release?.()
      release = null
    }
  }

  /** Signed out or another account: a local bridge belongs to no account, so its watch goes on. */
  dropCloud(): void {
    ;[...this.clouds.keys()].forEach((release) => release())
  }
}

/** A bridge posts prompts from prompt events only, so a prompt already pending when it starts
 *  watching comes as one right after the snapshot, and is not posted again by its next live news. */
function standingPrompts(listener: ConversationWatchListener): ConversationWatchListener {
  const restated = new Map<string, string>()
  return (event) => {
    if (event.kind === 'prompt') {
      const again =
        !event.answered && !event.closed && restated.get(event.paneKey) === event.prompt.promptId
      restated.delete(event.paneKey)
      if (again) {
        return
      }
    }
    listener(event)
    if (event.kind === 'snapshot') {
      for (const { trace, prompt, ...entry } of event.conversations) {
        if (prompt && !trace?.waitsForAgent) {
          const { conversation, worktreeId, paneKey, answers } = entry
          restated.set(paneKey, prompt.promptId)
          listener({ kind: 'prompt', conversation, worktreeId, paneKey, prompt, answers })
        }
      }
    }
  }
}
