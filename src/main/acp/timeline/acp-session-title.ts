import { normalizeAgentSessionConversationName } from '../../../shared/agent-session/conversation-naming/agent-session-conversation-name'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import type { ContentBlock, SessionUpdate } from '../generated/acp-protocol.generated'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'
import type { AcpStructuredChildren } from '../session/children/acp-structured-child-lifecycle'

const ACP_RENAME_COMMAND = /^\s*\/(?:rename|name)\s+\S/i

export type AcpSessionTitleStore = {
  get: (key: string) => string | undefined
  set: (key: string, title: string) => void
}

export type AcpTitleObservation = {
  title: string
  /** True when the provider already had a different observed title for this session. */
  changedFromBaseline: boolean
}

export type PersistedAcpProviderTitle = {
  providerSessionId: string
  title: string
}

const stores = new WeakMap<AcpStructuredChildren, AcpSessionTitleStore>()

/** Per-adapter title baselines across child restarts, keyed by `<chat>:<provider session>`. */
export function acpSessionTitleStoreFor(children: AcpStructuredChildren): AcpSessionTitleStore {
  const existing = stores.get(children)
  if (existing) {
    return existing
  }
  const store = new BoundedMap<string, string>({ maxEntries: 2_048 })
  stores.set(children, store)
  return store
}

export function acpPromptRenamesSession(prompt: readonly ContentBlock[] | undefined): boolean {
  if (!prompt) {
    return false
  }
  for (let i = prompt.length - 1; i >= 0; i -= 1) {
    const block = prompt[i]
    if (block?.type === 'text') {
      return ACP_RENAME_COMMAND.test(block.text)
    }
  }
  return false
}

/** Tracks the latest normalized title per main ACP provider session locally, seeded from an
 *  optional bounded store across in-process reattaches so cache eviction cannot cause a live
 *  session's duplicate turn-end snapshot to overwrite an Orca rename. */
export class AcpSessionTitleTracker {
  private readonly local = new Map<string, string>()

  constructor(private readonly shared?: AcpSessionTitleStore) {}

  knows(providerSessionId: string): boolean {
    return this.local.has(providerSessionId) || this.shared?.get(providerSessionId) !== undefined
  }

  seed(providerSessionId: string, title: string): void {
    this.local.set(providerSessionId, title)
    this.shared?.set(providerSessionId, title)
  }

  current(providerSessionId: string): string | undefined {
    return this.local.get(providerSessionId) ?? this.shared?.get(providerSessionId)
  }

  observe(
    providerSessionId: string,
    update: SessionUpdate,
    options: { live: boolean }
  ): AcpTitleObservation | null {
    if (update.sessionUpdate !== 'session_info_update' || !Object.hasOwn(update, 'title')) {
      return null
    }
    const normalized = normalizeAgentSessionConversationName(update.title)
    if (normalized === null) {
      return null
    }
    const previous = this.local.get(providerSessionId) ?? this.shared?.get(providerSessionId)
    this.local.set(providerSessionId, normalized)
    this.shared?.set(providerSessionId, normalized)
    if (!options.live || normalized === previous) {
      return null
    }
    return { title: normalized, changedFromBaseline: previous !== undefined }
  }
}

export function observeAcpSessionTitle(input: {
  tracker: AcpSessionTitleTracker
  sessionId: string
  providerSessionId: string
  update: SessionUpdate
  live: boolean
  resumed: boolean
  renamesSession: boolean
  providerTitle?: AcpStructuredSessionAdapterDeps['providerTitle']
  onTitleChanged?: AcpStructuredSessionAdapterDeps['onTitleChanged']
  persisted: PersistedAcpProviderTitle | null
}): PersistedAcpProviderTitle | null {
  const {
    tracker,
    sessionId,
    providerSessionId,
    update,
    live,
    resumed,
    renamesSession,
    providerTitle,
    onTitleChanged
  } = input
  if (update.sessionUpdate !== 'session_info_update' || !Object.hasOwn(update, 'title')) {
    return input.persisted
  }
  if (resumed && !tracker.knows(providerSessionId)) {
    const saved = providerTitle?.read(sessionId, providerSessionId)
    if (saved !== undefined) {
      tracker.seed(providerSessionId, saved)
    }
  }
  // A resumed session whose baseline neither this process nor the record knows seeds it from the
  // first live non-rename snapshot, so a stale provider title cannot overwrite an Orca rename.
  const seedsResumedBaseline =
    live && resumed && !tracker.knows(providerSessionId) && !renamesSession
  const observed = tracker.observe(providerSessionId, update, {
    live: live && !seedsResumedBaseline
  })
  if (observed !== null) {
    onTitleChanged?.(sessionId, observed.title, {
      preserveUserName: !observed.changedFromBaseline && !renamesSession
    })
  }
  const current = tracker.current(providerSessionId)
  if (current === undefined) {
    return input.persisted
  }
  const knownPersisted =
    input.persisted?.providerSessionId === providerSessionId
      ? input.persisted.title
      : providerTitle?.read(sessionId, providerSessionId)
  if (knownPersisted === current) {
    return { providerSessionId, title: current }
  }
  providerTitle?.write(sessionId, providerSessionId, current)
  return { providerSessionId, title: current }
}
