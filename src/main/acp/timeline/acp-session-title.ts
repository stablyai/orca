import { normalizeAgentSessionConversationName } from '../../../shared/agent-session/conversation-naming/agent-session-conversation-name'
import type { ContentBlock, SessionUpdate } from '../generated/acp-protocol.generated'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'

const ACP_RENAME_COMMAND = /^\s*\/(rename|name)\s+([\s\S]+)$/i

export type PersistedAcpProviderTitle = {
  providerSessionId: string
  title: string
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
    options: { live: boolean; matchesRequestedRename?: boolean }
  ): string | null {
    const previous = this.titles.get(providerSessionId)
    this.titles.set(providerSessionId, title)
    if (!options.live || (title === previous && !options.matchesRequestedRename)) {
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
  requestedRenameTitle: string | null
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
    requestedRenameTitle,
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
  const matchesRequestedRename =
    requestedRenameTitle !== null && normalized === requestedRenameTitle
  // Seed baseline on a title-less resume without firing so stale snapshots never clobber Orca names.
  const seedsResumedBaseline =
    live && resumed && !tracker.knows(providerSessionId) && !matchesRequestedRename
  const observed = tracker.observe(providerSessionId, normalized, {
    live: live && !seedsResumedBaseline,
    matchesRequestedRename
  })
  if (observed !== null) {
    onTitleChanged?.(sessionId, observed, { explicitRename: requestedRenameTitle !== null })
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
