import { isRestartContinuationMessage } from '#shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { getAgentRowPrimaryText } from '#shared/agent-status/presentation/agent-row-primary-text'
import { BOT_HOME_NAME } from '#shared/bots/chats/bot-home-of'
import { markdownPreviewLine } from '../components/markdown/parsing/markdown-preview-line'
import type { AgentListSection } from './agent-list-model'
import type { AgentListRow } from './agent-list-rows'

export type SimpleSessionLines = {
  title: string
  /** The title is the chat's own (a chat, bot, worker, or row grouped under its workspace). */
  chatTitle: boolean
  /** Project/workspace context or a bot's latest request under the title. */
  detail: string | null
  /** Where it runs: its relay host, and its computer when the list names computers. */
  place: string | null
}

/** A Simple session row leads with the chat's title and puts project/workspace context under it.
 *  A bot's Home leads with the bot's name, its other chats with their title, over the last request;
 *  a worker, and a row whose section already names its workspace, keep the chat's title with no
 *  workspace subtitle. With neither detail nor place the row is one line, its name centred. */
export function simpleSessionLines(
  row: AgentListRow,
  footer: AgentListSection['footer'],
  computer: string | null,
  feedPlace?: boolean
): SimpleSessionLines {
  const at = [row.entry.executionHost?.label, computer].filter(Boolean).join(' · ') || null
  // Beside a bot's request the computer only crowds it; Feed keeps it visible.
  const placeBy = (detail: string | null) => (feedPlace || !detail ? at : null)
  if (row.entry.bot) {
    const { agent, bot } = row.entry
    const detail =
      botLatestRequestLine(agent) || agent.lastAssistantMessage?.trim().split('\n')[0] || null
    // Every bot's Home is named alike, so only the bot's name tells them apart. A side chat can be named Home too.
    const namesBot =
      footer === 'workspace' &&
      row.title === BOT_HOME_NAME &&
      bot.chatSessionId !== null &&
      agent.paneKey === chatPaneKey(bot.chatSessionId)
    return {
      title: namesBot ? bot.name : row.title,
      chatTitle: !namesBot,
      detail: detail && markdownPreviewLine(detail),
      place: placeBy(detail)
    }
  }
  if (footer === 'workspace' && row.depth === 0) {
    const workspace = row.entry.workspaceName.trim()
    const rawTitle = row.title.trim()
    const normalizedTitle = rawTitle ? markdownPreviewLine(rawTitle) || rawTitle : ''
    const hasChatTitle = normalizedTitle.length > 0
    const title = hasChatTitle ? normalizedTitle : workspace
    const detail = workspaceContextDetail(title, row.entry.repo, workspace)
    return { title, chatTitle: hasChatTitle, detail, place: at }
  }
  return { title: row.title, chatTitle: true, detail: null, place: at }
}

export function workspaceContextDetail(
  title: string,
  repo: string | undefined,
  workspace: string
): string | null {
  const seen = new Set<string>([title.trim().toLowerCase()])
  const parts: string[] = []
  for (const raw of [repo, workspace]) {
    const part = raw?.trim()
    if (!part) {
      continue
    }
    const key = part.toLowerCase()
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    parts.push(part)
  }
  return parts.length > 0 ? parts.join(' · ') : null
}

// A person's request names them when the host knows who ("Ana · …"); an automation's run names the
// automation, not its prompt. Null from the host: only Orca has written. Older hosts send no field.
function botLatestRequestLine(agent: AgentListRow['entry']['agent']): string {
  const request = agent.botLatestRequest
  if (request === undefined) {
    if (isRestartContinuationMessage(agent.prompt.trim())) {
      return ''
    }
    return oneLine(getAgentRowPrimaryText({ prompt: agent.prompt }))
  }
  if (request === null) {
    return ''
  }
  return request.from === 'automation'
    ? request.name
    : [request.name, oneLine(request.text)].filter(Boolean).join(' · ')
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()
