import { agentLabel } from '../../../../shared/ai-vault/session-display/ai-vault-session-filters'
import type {
  ArchivedWorktreeChatEntry,
  ArchivedWorktreeChatMessage
} from '../../../../shared/archived-worktree-chats/archived-worktree-chat-types'

const MAX_CONTEXT_HANDOFF_CHARS = 12_000
const MAX_SINGLE_MESSAGE_CHARS = 2_400

function roleHeading(role: ArchivedWorktreeChatMessage['role']): string {
  if (role === 'user') {
    return 'User'
  }
  if (role === 'system') {
    return 'System'
  }
  return 'Assistant'
}

function truncateAtLimit(text: string, maxChars: number): string {
  const trimmed = text.trim()
  if (trimmed.length <= maxChars) {
    return trimmed
  }
  return `${trimmed.slice(0, maxChars)}\n…(truncated)`
}

export function buildArchivedChatContextHandoffDraft(
  entry: ArchivedWorktreeChatEntry,
  messages: readonly ArchivedWorktreeChatMessage[]
): string {
  const headerLines = [
    `Continuing from archived chat "${entry.title}" (${agentLabel(entry.agent)}${entry.originBranch ? `, origin branch: ${entry.originBranch}` : ''}).`,
    'The original worktree directory was deleted. Use the following prior conversation as context:',
    ''
  ]

  const formattedTurns: string[] = []
  if (messages.length > 0) {
    for (const message of messages) {
      const body = truncateAtLimit(message.text, MAX_SINGLE_MESSAGE_CHARS)
      if (!body) {
        continue
      }
      formattedTurns.push(`### ${roleHeading(message.role)}\n${body}`)
    }
  } else {
    if (entry.fallbackPreview?.firstUserPrompt?.trim()) {
      formattedTurns.push(
        `### User\n${truncateAtLimit(entry.fallbackPreview.firstUserPrompt, MAX_SINGLE_MESSAGE_CHARS)}`
      )
    }
    if (entry.fallbackPreview?.lastAssistantExcerpt?.trim()) {
      formattedTurns.push(
        `### Assistant\n${truncateAtLimit(entry.fallbackPreview.lastAssistantExcerpt, MAX_SINGLE_MESSAGE_CHARS)}`
      )
    }
  }

  // Keep the opening user prompt plus the newest turns within the handoff character budget.
  let selectedTurns: string[] = []
  let budget = MAX_CONTEXT_HANDOFF_CHARS
  if (formattedTurns.length > 0) {
    const firstTurn = formattedTurns[0]
    const tailTurns: string[] = []
    for (let i = formattedTurns.length - 1; i >= 1; i -= 1) {
      const turn = formattedTurns[i]
      if (turn.length + 2 > budget - firstTurn.length) {
        break
      }
      tailTurns.unshift(turn)
      budget -= turn.length + 2
    }
    const omitted = formattedTurns.length - 1 - tailTurns.length
    selectedTurns =
      omitted > 0
        ? [firstTurn, `_… ${omitted} earlier message(s) omitted …_`, ...tailTurns]
        : [firstTurn, ...tailTurns]
  }

  return [
    ...headerLines,
    ...(selectedTurns.length > 0
      ? selectedTurns
      : ['_(No saved message excerpts were available.)_']),
    '',
    '---',
    'Next request: '
  ].join('\n\n')
}
