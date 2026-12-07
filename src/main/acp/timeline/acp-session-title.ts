import { normalizeAgentSessionConversationName } from '../../../shared/agent-session/conversation-naming/agent-session-conversation-name'
import type { ContentBlock, SessionUpdate } from '../generated/acp-protocol.generated'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'

const ACP_RENAME_COMMAND = /^\s*\/(rename|name)\s+([\s\S]+)$/i
const MAX_ACKNOWLEDGED_RENAME_REQUESTS = 64

export type PersistedAcpProviderTitle = {
  providerSessionId: string
  title: string
}

export type AcpRequestedRename = {
  requestId: string
  title: string
}

type PendingTitleWrite = {
  sessionId: string
  providerSessionId: string
  title: string
  explicitRename: boolean
  renameRequestId: string | null
  providerTitle?: AcpStructuredSessionAdapterDeps['providerTitle']
  onTitleChanged?: AcpStructuredSessionAdapterDeps['onTitleChanged']
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'then' in value &&
    typeof value.then === 'function'
  )
}

export function acpPromptRequestedRenameTitle(
  prompt: readonly ContentBlock[] | undefined,
  availableCommands?: readonly { name: string }[]
): string | null {
  if (!prompt) {
    return null
  }
  for (let i = prompt.length - 1; i >= 0; i -= 1) {
    const block = prompt[i]
    if (block?.type === 'text') {
      const match = ACP_RENAME_COMMAND.exec(block.text)
      if (!match) {
        return null
      }
      if (
        match[1].toLowerCase() === 'name' &&
        !availableCommands?.some((command) => command.name.toLowerCase() === 'name')
      ) {
        return null
      }
      return normalizeAgentSessionConversationName(match[2])
    }
  }
  return null
}

export class AcpSessionTitleTracker {
  private readonly confirmed = new Map<string, string>()
  private readonly inFlight = new Map<string, PendingTitleWrite>()
  private readonly queued = new Map<string, PendingTitleWrite>()
  private readonly failedRetry = new Map<string, PendingTitleWrite>()
  private readonly acknowledgedRenames = new Set<string>()
  private persisted: PersistedAcpProviderTitle | null = null

  knows(providerSessionId: string): boolean {
    return (
      this.confirmed.has(providerSessionId) ||
      this.inFlight.has(providerSessionId) ||
      this.failedRetry.has(providerSessionId)
    )
  }

  seed(providerSessionId: string, title: string): void {
    this.confirmed.set(providerSessionId, title)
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
    const {
      sessionId,
      providerSessionId,
      update,
      live,
      resumed,
      requestedRename,
      providerTitle,
      onTitleChanged
    } = input
    if (update.sessionUpdate !== 'session_info_update') {
      return
    }
    if (!Object.hasOwn(update, 'title')) {
      if (live && !this.inFlight.has(providerSessionId)) {
        const retry = this.failedRetry.get(providerSessionId)
        if (retry) {
          this.failedRetry.delete(providerSessionId)
          this.startWrite({ ...retry, providerTitle, onTitleChanged })
        }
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
        this.seed(providerSessionId, saved)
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
      this.queued.delete(providerSessionId)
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
    if (active) {
      const latest = this.queued.get(providerSessionId) ?? active
      const samePending =
        latest.title === normalized &&
        (!explicitRename || (latest.explicitRename && latest.renameRequestId === renameRequestId))
      if (!samePending) {
        this.queued.set(providerSessionId, {
          sessionId,
          providerSessionId,
          title: normalized,
          explicitRename,
          renameRequestId,
          providerTitle,
          onTitleChanged
        })
      }
      return
    }

    if (normalized === this.confirmed.get(providerSessionId) && !explicitRename) {
      this.failedRetry.delete(providerSessionId)
      this.persist(sessionId, providerSessionId, normalized, providerTitle)
      return
    }

    this.failedRetry.delete(providerSessionId)
    this.startWrite({
      sessionId,
      providerSessionId,
      title: normalized,
      explicitRename,
      renameRequestId,
      providerTitle,
      onTitleChanged
    })
  }

  private startWrite(entry: PendingTitleWrite): void {
    this.inFlight.set(entry.providerSessionId, entry)
    let result: Promise<void> | void
    try {
      result = entry.onTitleChanged?.(entry.sessionId, entry.title, {
        explicitRename: entry.explicitRename
      })
    } catch {
      this.onWriteFailed(entry)
      return
    }
    if (isPromiseLike(result)) {
      void result.then(
        () => this.onWriteSucceeded(entry),
        () => this.onWriteFailed(entry)
      )
      return
    }
    this.onWriteSucceeded(entry)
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
    if (this.queued.has(providerSessionId)) {
      this.drainQueued(providerSessionId)
      return
    }
    this.failedRetry.set(providerSessionId, entry)
  }

  private drainQueued(providerSessionId: string): void {
    const next = this.queued.get(providerSessionId)
    if (!next) {
      return
    }
    this.queued.delete(providerSessionId)
    const explicitRename =
      next.explicitRename &&
      (next.renameRequestId === null || !this.acknowledgedRenames.has(next.renameRequestId))
    if (next.title === this.confirmed.get(providerSessionId) && !explicitRename) {
      return
    }
    this.startWrite({ ...next, explicitRename })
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

export function observeAcpSessionTitle(input: {
  tracker: AcpSessionTitleTracker
  sessionId: string
  providerSessionId: string
  update: SessionUpdate
  live: boolean
  resumed: boolean
  requestedRename: AcpRequestedRename | null
  providerTitle?: AcpStructuredSessionAdapterDeps['providerTitle']
  onTitleChanged?: AcpStructuredSessionAdapterDeps['onTitleChanged']
}): void {
  input.tracker.observeUpdate(input)
}
