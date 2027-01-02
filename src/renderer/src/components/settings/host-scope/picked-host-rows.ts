import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { getChatBehaviorTitle } from '../chat/chat-behavior-search'
import { CHAT_NAME_AGENT_SECTION_ID } from '../chat/chat-naming-search'
import { getSettingsTitleTargetId } from '../section-layout/settings-target-highlight'

/** Chat & voice rows that edit what the picked server saves; every other row there is this computer's. */
const SERVER_ROWS: ReadonlySet<string> = new Set([
  'chat-launch-default',
  'chat-permissions',
  'chat-resume-on-restart',
  'chat-idle-stop',
  'chat-usage-limit-auto-continue',
  'chat-idle-compaction',
  'chat-background-compaction',
  'chat-claude-artifact-tool',
  'chat-prompt-suggestions',
  'chat-shell-environment'
])

/** WSL hosts follow this computer's chat names (pushWslOrcadHostChatAutoName). */
export function isChatNameRow(rowId: string | undefined): boolean {
  return rowId === 'chat-names' || rowId === CHAT_NAME_AGENT_SECTION_ID
}

export function showsPickedHostRow(rowId: string, rows: SettingsHostScope['rows']): boolean {
  return (
    !rows ||
    SERVER_ROWS.has(rowId) ||
    (rows !== 'wsl' && isChatNameRow(rowId)) ||
    rowId === getSettingsTitleTargetId(getChatBehaviorTitle())
  )
}

/** Whether a link or search result needs this computer picked, as the picked host's page lacks its row. */
export function needsThisComputer(
  sectionId: string,
  rowId: string | undefined,
  rows: SettingsHostScope['rows']
): boolean {
  return sectionId === 'voice'
    ? Boolean(rows)
    : sectionId === 'chat' &&
        rowId !== undefined &&
        // The title names this computer's switch; a server's page keeps only the row under it.
        ((Boolean(rows) && rowId === 'chat-prompt-suggestions') || !showsPickedHostRow(rowId, rows))
}
