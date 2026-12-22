import { parseOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { structuredChatTabById } from '@/lib/agent-session/tab-identity/structured-chat-tab-index'
import type { DashboardSnapshotInput } from './build-dashboard-snapshot'
import type { DashboardAgentRow } from '../rows/dashboard-agent-row'

// Status previews can flatten the banner and subject onto a single line.
export function mailPreview(prompt: string | undefined) {
  if (!prompt?.startsWith('──── From: ')) {
    return null
  }
  const match = /^──── From: (.+?)(?: \[[^\]]+\]){0,2} \(\w+\) ────\s+Subject: ([^\r\n]+)/.exec(
    prompt
  )
  if (!match) {
    return null
  }
  const [, label, subject] = match
  if (!label || !subject) {
    return null
  }
  const local = /^(.+) \(([^()]+)\)$/.exec(label)
  if (local?.[2] && local[1] === local[2].toUpperCase()) {
    return { address: local[2], subject }
  }
  return label.includes(' on ') ? { address: label, subject } : null
}

export function dashboardSenderName(
  state: DashboardSnapshotInput,
  row: DashboardAgentRow
): string | undefined {
  const mail = mailPreview(row.entry.prompt)
  const sessionId = mail && parseOrcaSessionAddress(mail.address)
  if (!sessionId || !state.dashboardBots?.length) {
    return undefined
  }
  const chat = structuredChatTabById(state.unifiedTabsByWorktree, row.tab.worktreeId, row.tab.id)
  const owner = chat && (state.chatNames.get(chat)?.owner ?? chat.executionHostId)
  if (!owner) {
    return undefined
  }
  return state.dashboardBots.find((bot) => bot.hostId === owner && bot.chatSessionId === sessionId)
    ?.name
}
