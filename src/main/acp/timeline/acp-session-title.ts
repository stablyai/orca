import { normalizeAgentSessionConversationName } from '../../../shared/agent-session/conversation-naming/agent-session-conversation-name'
import type { ContentBlock, SessionUpdate } from '../generated/acp-protocol.generated'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'

const ACP_RENAME_COMMAND = /^\s*\/(?:rename|name)\s+\S/i

export type PersistedAcpProviderTitle = {
  providerSessionId: string
  title: string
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

export class AcpSessionTitleTracker {
  private readonly titles = new Map<string, string>()

  knows(providerSessionId: string): boolean {
    return this.titles.has(providerSessionId)
  }

  seed(providerSessionId: string, title: string): void {
    this.titles.set(providerSessionId, title)
  }

  observe(
    providerSessionId: string,
    title: string,
    options: { live: boolean; force?: boolean }
  ): string | null {
    const previous = this.titles.get(providerSessionId)
    this.titles.set(providerSessionId, title)
    if (!options.live || (title === previous && !options.force)) {
      return null
    }
    return title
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
  const normalized = normalizeAgentSessionConversationName(update.title)
  if (normalized === null) {
    return input.persisted
  }
  if (resumed && !tracker.knows(providerSessionId)) {
    const saved = providerTitle?.read(sessionId, providerSessionId)
    if (saved !== undefined) {
      tracker.seed(providerSessionId, saved)
    }
  }
  // Seed baseline on a title-less resume without firing so stale snapshots never clobber Orca names.
  const seedsResumedBaseline =
    live && resumed && !tracker.knows(providerSessionId) && !renamesSession
  const observed = tracker.observe(providerSessionId, normalized, {
    live: live && !seedsResumedBaseline,
    force: renamesSession
  })
  if (observed !== null) {
    onTitleChanged?.(sessionId, observed, { explicitRename: renamesSession })
  }
  const knownPersisted =
    input.persisted?.providerSessionId === providerSessionId
      ? input.persisted.title
      : providerTitle?.read(sessionId, providerSessionId)
  if (knownPersisted === normalized) {
    return { providerSessionId, title: normalized }
  }
  providerTitle?.write(sessionId, providerSessionId, normalized)
  return { providerSessionId, title: normalized }
}
