import { agentShownMessage } from '../../../src/shared/agent-status/presentation/agent-shown-message'
import { getAgentRowPrimaryText } from '../../../src/shared/agent-status/presentation/agent-row-primary-text'
import { formatAgentToolPreviewLine } from '../../../src/shared/agent-status/presentation/agent-tool-preview'
import { formatMobileAgentTypeLabel } from './mobile-tui-agents'
import { withoutNativeChatVisualDirectiveLines } from '../../../src/shared/native-chat/visuals/native-chat-visual-directive'
import {
  type ComposedSearchQuery,
  includesComposedSearchText
} from '../../../src/shared/quick-open/quick-open-path-search'
import { foldSearchText } from '../../../src/shared/locale-lowercase-index'
import { markdownPreviewLine } from '../components/markdown/parsing/markdown-preview-line'
import type { RuntimeWorktreeAgentRow } from '../../../src/shared/worktree/catalog/runtime-worktree-contracts'
import type { HomeAgentEntry } from '../worktree/catalog/home-worktree-info'
import type { AgentStatusGroup } from './agent-list-rows'
import { shortBranchName } from '../worktree/row-presentation/worktree-display-name'

/** The row's name: what the conversation is called, else its task, else what it was asked. */
export function agentListTitle(agent: RuntimeWorktreeAgentRow, hostId?: string | null): string {
  return (
    agent.conversationName?.trim() ||
    agent.displayName?.trim() ||
    agent.taskTitle?.trim() ||
    getAgentRowPrimaryText({ prompt: agent.prompt }) ||
    formatMobileAgentTypeLabel(agent.agentType, hostId)
  )
}

function oneLine(text: string | null | undefined): string {
  return text?.replace(/\s+/g, ' ').trim() ?? ''
}

// A worktree agent row or a session tab's AgentStatusEntry, which leaves these optional.
type AgentPreviewSource = Pick<RuntimeWorktreeAgentRow, 'prompt'> & {
  lastAssistantMessage?: string | null
  toolName?: string | null
  toolInput?: string | null
}

function lastMessage(agent: AgentPreviewSource): string {
  const message = agentShownMessage(agent.lastAssistantMessage)
  return message ? markdownPreviewLine(withoutNativeChatVisualDirectiveLines(message)) : ''
}

/**
 * The row's second line: what it waits on or is doing, else what it last said. A last-seen row
 * (`group` null) shows no tool, since the tool call is long over. Messages lose their Markdown;
 * tool text stays exact, since it can be a command to approve.
 */
export function agentListPreview(
  agent: AgentPreviewSource,
  group: AgentStatusGroup | null,
  title: string
): string {
  const tool =
    group === null ? '' : oneLine(formatAgentToolPreviewLine(agent, false, group !== 'needs-you'))
  const preview =
    group === 'needs-you' || group === 'working'
      ? tool || lastMessage(agent)
      : lastMessage(agent) || tool
  if (preview) {
    return preview
  }
  const prompt = getAgentRowPrimaryText({ prompt: agent.prompt })
  // Titles keep their Markdown, so compare before cleaning.
  return oneLine(prompt) === title ? '' : markdownPreviewLine(prompt)
}

/** Search covers what the row shows plus the prompt. */
export function agentListEntryMatches(
  entry: HomeAgentEntry,
  words: readonly ComposedSearchQuery[],
  hostId?: string | null
): boolean {
  const { agent } = entry
  const fields = [
    agentListTitle(agent, hostId),
    agent.activity?.listed === true ? agent.activity.title : null,
    entry.workspaceName,
    shortBranchName(entry.branch),
    entry.repo,
    formatMobileAgentTypeLabel(agent.agentType, hostId),
    agent.prompt,
    agent.lastAssistantMessage
  ].flatMap((field) => (typeof field === 'string' ? [foldSearchText(field)] : []))
  return words.every((word) => fields.some((field) => includesComposedSearchText(field, word)))
}
