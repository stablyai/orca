import { normalizeAgentSessionConversationName } from '../../../shared/agent-session/conversation-naming/agent-session-conversation-name'
import type { AgentSessionUserNameExpectation } from '../../runtime/agent-session/records/agent-session-record-conversation-name'
import type { ContentBlock, SessionUpdate } from '../generated/acp-protocol.generated'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'

const ACP_RENAME_COMMAND = /^\s*\/(rename|name)\s+([\s\S]+)$/i
const MAX_ACKNOWLEDGED_RENAME_REQUESTS = 64

export type PersistedAcpProviderTitle = { providerSessionId: string; title: string }
export type AcpRequestedRename = { requestId: string; title: string }

type PendingTitleWrite = {
  sessionId: string
  providerSessionId: string
  title: string
  explicitRename: boolean
  renameRequestId: string | null
  expectation?: AgentSessionUserNameExpectation
  providerTitle?: AcpStructuredSessionAdapterDeps['providerTitle']
  onTitleChanged?: AcpStructuredSessionAdapterDeps['onTitleChanged']
}

const isPromiseLike = (value: unknown): value is PromiseLike<unknown> =>
  typeof value === 'object' && value !== null && 'then' in value && typeof value.then === 'function'

export function acpPromptRequestedRenameTitle(
  prompt: readonly ContentBlock[] | undefined,
  availableCommands?: readonly { name: string }[]
): string | null {
  const block = prompt?.findLast((item) => item.type === 'text')
  if (!block || block.type !== 'text') {
    return null
  }
  const match = ACP_RENAME_COMMAND.exec(block.text)
  if (
    !match ||
    (match[1].toLowerCase() === 'name' &&
      !availableCommands?.some((command) => command.name.toLowerCase() === 'name'))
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
    providerTitle?: AcpStructuredSessionAdapterDeps['providerTitle']
    onTitleChanged?: AcpStructuredSessionAdapterDeps['onTitleChanged']
  }): void {
    const { sessionId, providerSessionId, update, live, resumed } = input
    const { requestedRename, providerTitle, onTitleChanged } = input
    if (update.sessionUpdate !== 'session_info_update') {
      return
    }
    if (!Object.hasOwn(update, 'title')) {
      const retry =
        live && !this.inFlight.has(providerSessionId)
          ? this.failedRetry.get(providerSessionId)
          : undefined
      if (retry) {
        this.failedRetry.delete(providerSessionId)
        this.startWrite({ ...retry, providerTitle, onTitleChanged })
      }
      return
    }
    const normalized = normalizeAgentSessionConversationName(update.title)
    if (normalized === null) {
      return
    }
    if (resumed && !this.knows(providerSessionId)) {
      const saved = providerTitle?.read(sessionId, providerSessionId)
      if (saved !== undefined) {
        this.confirmed.set(providerSessionId, saved)
      }
    }
    const unacknowledgedRename =
      requestedRename !== null &&
      normalized === requestedRename.title &&
      !this.acknowledgedRenames.has(requestedRename.requestId)
    const retry = this.failedRetry.get(providerSessionId)
    const retryingExplicitRename =
      retry !== undefined &&
      retry.title === normalized &&
      retry.explicitRename &&
      (retry.renameRequestId === null || !this.acknowledgedRenames.has(retry.renameRequestId))
    // Seed baseline on a title-less resume without firing so stale snapshots never clobber Orca names.
    const seedsResumedBaseline =
      live && resumed && !this.knows(providerSessionId) && !unacknowledgedRename
    if (!live || seedsResumedBaseline) {
      this.failedRetry.delete(providerSessionId)
      this.queuedExplicit.delete(providerSessionId)
      this.queuedAuto.delete(providerSessionId)
      this.confirmed.set(providerSessionId, normalized)
      if (!this.inFlight.has(providerSessionId)) {
        this.persist(sessionId, providerSessionId, normalized, providerTitle)
      }
      return
    }

    const explicitRename = unacknowledgedRename || retryingExplicitRename
    const renameRequestId = unacknowledgedRename
      ? requestedRename.requestId
      : retryingExplicitRename
        ? retry.renameRequestId
        : null
    const active = this.inFlight.get(providerSessionId)
    const reusingRetryExpectation =
      retryingExplicitRename &&
      (!unacknowledgedRename || retry.renameRequestId === requestedRename.requestId)
    const expectation = explicitRename
      ? reusingRetryExpectation
        ? retry.expectation
        : active?.explicitRename
          ? undefined
          : providerTitle?.readNameExpectation?.(sessionId)
      : undefined
    const entry: PendingTitleWrite = {
      sessionId,
      providerSessionId,
      title: normalized,
      explicitRename,
      renameRequestId,
      expectation,
      providerTitle,
      onTitleChanged
    }

    if (active) {
      if (explicitRename) {
        const existing =
          this.queuedExplicit.get(providerSessionId) ?? (active.explicitRename ? active : undefined)
        const sameExplicit =
          existing?.title === normalized && existing.renameRequestId === renameRequestId
        this.queuedAuto.delete(providerSessionId)
        if (!sameExplicit) {
          this.failedRetry.delete(providerSessionId)
          this.queuedExplicit.set(providerSessionId, entry)
        }
        return
      }
      const latest =
        this.queuedAuto.get(providerSessionId) ??
        this.queuedExplicit.get(providerSessionId) ??
        active
      if (latest.title !== normalized) {
        this.queuedAuto.set(providerSessionId, entry)
      }
      return
    }

    if (normalized === this.confirmed.get(providerSessionId) && !explicitRename) {
      if (!retry?.explicitRename) {
        this.failedRetry.delete(providerSessionId)
      }
      this.persist(sessionId, providerSessionId, normalized, providerTitle)
      return
    }

    if (explicitRename || !retry?.explicitRename) {
      this.failedRetry.delete(providerSessionId)
    }
    this.startWrite(entry)
  }

  private startWrite(entry: PendingTitleWrite): void {
    const expectation =
      entry.explicitRename && entry.expectation === undefined
        ? entry.providerTitle?.readNameExpectation?.(entry.sessionId)
        : entry.expectation
    const activeEntry = expectation === entry.expectation ? entry : { ...entry, expectation }
    this.inFlight.set(activeEntry.providerSessionId, activeEntry)
    let result: Promise<void> | void
    try {
      result = activeEntry.onTitleChanged?.(activeEntry.sessionId, activeEntry.title, {
        explicitRename: activeEntry.explicitRename,
        ...(activeEntry.expectation ? { expectation: activeEntry.expectation } : {})
      })
    } catch {
      this.onWriteFailed(activeEntry)
      return
    }
    if (isPromiseLike(result)) {
      void result.then(
        () => this.onWriteSucceeded(activeEntry),
        () => this.onWriteFailed(activeEntry)
      )
      return
    }
    this.onWriteSucceeded(activeEntry)
  }

  private onWriteSucceeded(entry: PendingTitleWrite): void {
    const { sessionId, providerSessionId, title, explicitRename, renameRequestId, providerTitle } =
      entry
    this.inFlight.delete(providerSessionId)
    this.confirmed.set(providerSessionId, title)
    if (explicitRename && renameRequestId !== null) {
      this.acknowledgeRename(renameRequestId)
    }
    this.persist(sessionId, providerSessionId, title, providerTitle)
    this.drainQueued(providerSessionId)
  }

  private onWriteFailed(entry: PendingTitleWrite): void {
    const { providerSessionId } = entry
    this.inFlight.delete(providerSessionId)
    if (this.queuedExplicit.has(providerSessionId)) {
      this.drainQueued(providerSessionId)
      return
    }
    if (entry.explicitRename) {
      this.failedRetry.set(providerSessionId, entry)
      this.drainQueued(providerSessionId)
      return
    }
    if (this.queuedAuto.has(providerSessionId)) {
      this.drainQueued(providerSessionId)
    } else if (!this.failedRetry.get(providerSessionId)?.explicitRename) {
      this.failedRetry.set(providerSessionId, entry)
    }
  }

  private drainQueued(providerSessionId: string): void {
    const nextExplicit = this.queuedExplicit.get(providerSessionId)
    if (nextExplicit) {
      this.queuedExplicit.delete(providerSessionId)
      const explicitRename =
        nextExplicit.renameRequestId === null ||
        !this.acknowledgedRenames.has(nextExplicit.renameRequestId)
      if (nextExplicit.title === this.confirmed.get(providerSessionId) && !explicitRename) {
        this.drainQueued(providerSessionId)
        return
      }
      this.startWrite({ ...nextExplicit, explicitRename })
      return
    }
    const nextAuto = this.queuedAuto.get(providerSessionId)
    if (nextAuto) {
      this.queuedAuto.delete(providerSessionId)
      if (nextAuto.title !== this.confirmed.get(providerSessionId)) {
        this.startWrite(nextAuto)
      }
    }
  }

  private acknowledgeRename(requestId: string): void {
    this.acknowledgedRenames.add(requestId)
    if (this.acknowledgedRenames.size > MAX_ACKNOWLEDGED_RENAME_REQUESTS) {
      const oldest = this.acknowledgedRenames.values().next().value
      if (oldest !== undefined) {
        this.acknowledgedRenames.delete(oldest)
      }
    }
  }

  private persist(
    sessionId: string,
    providerSessionId: string,
    title: string,
    providerTitle?: AcpStructuredSessionAdapterDeps['providerTitle']
  ): void {
    if (!providerTitle) {
      return
    }
    const knownPersisted =
      this.persisted?.providerSessionId === providerSessionId
        ? this.persisted.title
        : providerTitle.read(sessionId, providerSessionId)
    if (knownPersisted === title) {
      this.persisted = { providerSessionId, title }
      return
    }
    const writeResult = providerTitle.write(sessionId, providerSessionId, title)
    if (isPromiseLike(writeResult)) {
      void writeResult.then(
        () => {
          if (this.confirmed.get(providerSessionId) === title) {
            this.persisted = { providerSessionId, title }
          }
        },
        () => undefined
      )
      return
    }
    this.persisted = { providerSessionId, title }
  }
}

export function observeAcpSessionTitle(
  input: { tracker: AcpSessionTitleTracker } & Parameters<
    AcpSessionTitleTracker['observeUpdate']
  >[0]
): void {
  input.tracker.observeUpdate(input)
}
