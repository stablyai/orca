import { normalizeAgentSessionConversationName } from '#shared/agent-session/conversation-naming/agent-session-conversation-name'
import type { AgentSessionUserNameExpectation } from '../../runtime/agent-session/records/agent-session-record-conversation-name'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { ContentBlock, SessionUpdate } from '../generated/acp-protocol.generated'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'

const ACP_RENAME_COMMAND = /^\s*\/(rename|name|title)\s+([\s\S]+)$/i
const MAX_ACKNOWLEDGED_RENAME_REQUESTS = 64

export type PersistedAcpProviderTitle = { providerSessionId: string; title: string }
export type AcpRequestedRename = { requestId: string; title: string }

type ProviderTitleStore = NonNullable<AcpStructuredSessionAdapterDeps['providerTitle']>

type PendingTitleWrite = {
  sessionId: string
  providerSessionId: string
  title: string
  explicitRename: boolean
  renameRequestId: string | null
  expectation?: AgentSessionUserNameExpectation
  providerTitle?: ProviderTitleStore
  onTitleChanged?: AcpStructuredSessionAdapterDeps['onTitleChanged']
}

const isPromiseLike = <T>(value: T | PromiseLike<T>): value is PromiseLike<T> =>
  typeof value === 'object' && value !== null && 'then' in value && typeof value.then === 'function'

const matchesPreWriteExpectation = (
  queued: AgentSessionUserNameExpectation | undefined,
  completed: AgentSessionUserNameExpectation | undefined
): boolean =>
  queued !== undefined &&
  completed !== undefined &&
  (queued.expectedNameSource === null ||
    (queued.expectedName === completed.expectedName &&
      queued.expectedNameSource === completed.expectedNameSource))

export function acpPromptRequestedRenameTitle(
  prompt: readonly ContentBlock[] | undefined,
  availableCommands?: readonly { name: string }[]
): string | null {
  const block = prompt?.findLast((item) => item.type === 'text')
  if (!block || block.type !== 'text') {
    return null
  }
  const match = ACP_RENAME_COMMAND.exec(block.text)
  const name = match?.[1].toLowerCase()
  if (
    !match ||
    (name !== 'rename' &&
      !availableCommands?.some((command) => command.name.toLowerCase() === name))
  ) {
    return null
  }
  return normalizeAgentSessionConversationName(match[2])
}

export class AcpSessionTitleTracker {
  private readonly confirmed = new Map<string, string>()
  private readonly inFlight = new Map<string, PendingTitleWrite>()
  private readonly queuedExplicit = new Map<string, PendingTitleWrite>()
  private readonly queuedAuto = new Map<string, PendingTitleWrite>()
  private readonly failedRetry = new Map<string, PendingTitleWrite>()
  private readonly acknowledgedRenames = new Set<string>()
  private persisted: PersistedAcpProviderTitle | null = null
  private persistInFlight = false
  private queuedPersist:
    | (PersistedAcpProviderTitle & { sessionId: string; providerTitle: ProviderTitleStore })
    | null = null

  constructor(private readonly dialect: Pick<AcpDialect, 'placeholderTitle'> = {}) {}

  private knows(id: string): boolean {
    return this.confirmed.has(id) || this.inFlight.has(id) || this.failedRetry.has(id)
  }

  observeUpdate(input: {
    sessionId: string
    providerSessionId: string
    update: SessionUpdate
    live: boolean
    resumed: boolean
    requestedRename: AcpRequestedRename | null
    providerTitle?: ProviderTitleStore
    onTitleChanged?: AcpStructuredSessionAdapterDeps['onTitleChanged']
  }): void {
    const { sessionId, update, live, resumed, requestedRename, providerTitle, onTitleChanged } =
      input
    const id = input.providerSessionId
    if (update.sessionUpdate !== 'session_info_update') {
      return
    }
    if (!Object.hasOwn(update, 'title')) {
      const retry = live && !this.inFlight.has(id) ? this.failedRetry.get(id) : undefined
      if (retry) {
        this.failedRetry.delete(id)
        this.startWrite({ ...retry, providerTitle, onTitleChanged })
      }
      return
    }
    const normalized = normalizeAgentSessionConversationName(update.title)
    const untitled = this.dialect.placeholderTitle?.(update)
    if ((resumed || untitled) && !this.knows(id)) {
      // Once seen untitled, the next title is new, not a stale snapshot.
      const saved = providerTitle?.read(sessionId, id) ?? (untitled ? '' : undefined)
      if (saved !== undefined) {
        this.confirmed.set(id, saved)
      }
    }
    if (normalized === null || untitled) {
      return
    }
    const unacknowledgedRename =
      requestedRename !== null &&
      normalized === requestedRename.title &&
      !this.acknowledgedRenames.has(requestedRename.requestId)
    const retry = this.failedRetry.get(id)
    const retryingExplicitRename =
      retry !== undefined &&
      retry.title === normalized &&
      retry.explicitRename &&
      (retry.renameRequestId === null || !this.acknowledgedRenames.has(retry.renameRequestId))
    // Seed baseline on a title-less resume without firing so stale snapshots never clobber Orca names.
    if (!live || (resumed && !this.knows(id) && !unacknowledgedRename)) {
      this.failedRetry.delete(id)
      this.queuedExplicit.delete(id)
      this.queuedAuto.delete(id)
      this.confirmed.set(id, normalized)
      if (!this.inFlight.has(id)) {
        this.persist(sessionId, id, normalized, providerTitle)
      }
      return
    }

    const explicitRename = unacknowledgedRename || retryingExplicitRename
    const renameRequestId = unacknowledgedRename
      ? requestedRename.requestId
      : retryingExplicitRename
        ? retry.renameRequestId
        : null
    const active = this.inFlight.get(id)
    const reuseRetry =
      retryingExplicitRename &&
      (!unacknowledgedRename || retry.renameRequestId === requestedRename.requestId)
    const expectation = explicitRename
      ? reuseRetry
        ? retry.expectation
        : providerTitle?.readNameExpectation?.(sessionId)
      : undefined
    const entry: PendingTitleWrite = {
      sessionId,
      providerSessionId: id,
      title: normalized,
      explicitRename,
      renameRequestId,
      expectation,
      providerTitle,
      onTitleChanged
    }

    if (active) {
      if (explicitRename) {
        const existing = this.queuedExplicit.get(id) ?? (active.explicitRename ? active : undefined)
        const sameExplicit =
          existing?.title === normalized && existing.renameRequestId === renameRequestId
        this.queuedAuto.delete(id)
        if (!sameExplicit) {
          this.failedRetry.delete(id)
          this.queuedExplicit.set(id, entry)
        }
      } else if (
        (this.queuedAuto.get(id) ?? this.queuedExplicit.get(id) ?? active).title !== normalized
      ) {
        this.queuedAuto.set(id, entry)
      }
      return
    }

    if (explicitRename || !retry?.explicitRename) {
      this.failedRetry.delete(id)
    }
    if (normalized === this.confirmed.get(id) && !explicitRename) {
      this.persist(sessionId, id, normalized, providerTitle)
      return
    }
    this.startWrite(entry)
  }

  private startWrite(entry: PendingTitleWrite): void {
    this.inFlight.set(entry.providerSessionId, entry)
    let result: Promise<boolean | void> | boolean | void
    try {
      result = entry.onTitleChanged?.(entry.sessionId, entry.title, {
        explicitRename: entry.explicitRename,
        ...(entry.expectation ? { expectation: entry.expectation } : {})
      })
    } catch {
      this.onWriteFailed(entry)
      return
    }
    if (isPromiseLike(result)) {
      void result.then(
        (changed) => this.onWriteSucceeded(entry, changed !== false),
        () => this.onWriteFailed(entry)
      )
    } else {
      this.onWriteSucceeded(entry, result !== false)
    }
  }

  private onWriteSucceeded(entry: PendingTitleWrite, changed: boolean): void {
    const { sessionId, providerSessionId: id, title, explicitRename, renameRequestId } = entry
    this.inFlight.delete(id)
    this.confirmed.set(id, title)
    if (explicitRename && renameRequestId !== null) {
      this.acknowledgedRenames.add(renameRequestId)
      if (this.acknowledgedRenames.size > MAX_ACKNOWLEDGED_RENAME_REQUESTS) {
        const [oldest] = this.acknowledgedRenames
        if (oldest !== undefined) {
          this.acknowledgedRenames.delete(oldest)
        }
      }
    }
    if (explicitRename && changed) {
      const queued = this.queuedExplicit.get(id)
      if (queued && matchesPreWriteExpectation(queued.expectation, entry.expectation)) {
        this.queuedExplicit.set(id, {
          ...queued,
          expectation: { expectedName: title, expectedNameSource: 'user' }
        })
      }
    }
    this.persist(sessionId, id, title, entry.providerTitle)
    this.drainQueued(id)
  }

  private onWriteFailed(entry: PendingTitleWrite): void {
    const id = entry.providerSessionId
    this.inFlight.delete(id)
    if (entry.explicitRename && !this.queuedExplicit.has(id)) {
      this.failedRetry.set(id, entry)
    }
    if (this.queuedExplicit.has(id) || this.queuedAuto.has(id)) {
      this.drainQueued(id)
    } else if (!entry.explicitRename && !this.failedRetry.get(id)?.explicitRename) {
      this.failedRetry.set(id, entry)
    }
  }

  private drainQueued(id: string): void {
    const nextExplicit = this.queuedExplicit.get(id)
    if (nextExplicit) {
      this.queuedExplicit.delete(id)
      const explicitRename =
        nextExplicit.renameRequestId === null ||
        !this.acknowledgedRenames.has(nextExplicit.renameRequestId)
      if (nextExplicit.title === this.confirmed.get(id) && !explicitRename) {
        this.drainQueued(id)
      } else {
        this.startWrite({ ...nextExplicit, explicitRename })
      }
      return
    }
    const nextAuto = this.queuedAuto.get(id)
    if (nextAuto) {
      this.queuedAuto.delete(id)
      if (nextAuto.title !== this.confirmed.get(id)) {
        this.startWrite(nextAuto)
      }
    }
  }

  private persist(
    sessionId: string,
    id: string,
    title: string,
    providerTitle?: ProviderTitleStore
  ): void {
    if (!providerTitle) {
      return
    }
    if (this.persistInFlight) {
      this.queuedPersist = { sessionId, providerSessionId: id, title, providerTitle }
      return
    }
    const known =
      this.persisted?.providerSessionId === id
        ? this.persisted.title
        : providerTitle.read(sessionId, id)
    if (known === title) {
      this.persisted = { providerSessionId: id, title }
      return
    }
    let writeResult: Promise<void> | void
    try {
      writeResult = providerTitle.write(sessionId, id, title)
    } catch {
      return
    }
    if (!isPromiseLike(writeResult)) {
      this.persisted = { providerSessionId: id, title }
      return
    }
    this.persistInFlight = true
    const done = (ok: boolean) => {
      if (ok) {
        this.persisted = { providerSessionId: id, title }
      }
      const next = this.queuedPersist
      this.persistInFlight = false
      this.queuedPersist = null
      if (next) {
        this.persist(next.sessionId, next.providerSessionId, next.title, next.providerTitle)
      }
    }
    void writeResult.then(
      () => done(true),
      () => done(false)
    )
  }
}
