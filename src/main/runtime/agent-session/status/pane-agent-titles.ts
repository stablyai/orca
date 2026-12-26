import {
  type AgentStatus,
  isClaudeManagementTitle
} from '#shared/agent-status/title/agent-title-core'
import { detectAgentStatusFromTitle } from '#shared/agent-status/title/agent-title-status'
import { sawTerminalSpawn } from '../../terminal/input/terminal-command-paint-record'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { TerminalRecords } from '../../terminal/records/terminal-records-contract'
import { detectExplicitIdleStatusFromTitle } from '../../terminal/wait/terminal-wait-detection'

type PaneTitles = Pick<TerminalRecords, 'leaves' | 'windowTabs'>

/** Keeps a Claude management title on the record until a later title shows an agent's own status. */
export function recordManagementTitle(
  pty: RuntimePtyWorktreeRecord,
  title: string | null | undefined,
  observedAt: number
): void {
  const trimmed = title?.trim()
  if (!trimmed) {
    return
  }
  if (isClaudeManagementTitle(trimmed)) {
    pty.managementTitle = trimmed
    pty.managementTitleAt = observedAt
    return
  }
  if (detectAgentStatusFromTitle(trimmed) !== null && observedAt >= (pty.managementTitleAt ?? -1)) {
    pty.managementTitle = null
    pty.managementTitleAt = null
  }
}

/** Whether an adopted terminal's title says its agent rests. Its pane's title stands in until it sends one,
 *  unless this run started the process: that title may be the exited agent's. */
export function adoptedPtyIdleStatus(
  panes: PaneTitles,
  pty: RuntimePtyWorktreeRecord
): AgentStatus | null {
  const title = pty.lastOscTitle ?? (sawTerminalSpawn(pty) ? null : paneTitleOf(panes, pty))
  return title ? detectExplicitIdleStatusFromTitle(title) : null
}

function paneTitleOf(
  { leaves, windowTabs }: PaneTitles,
  pty: RuntimePtyWorktreeRecord
): string | null {
  for (const leaf of leaves.values()) {
    if (leaf.ptyId !== pty.ptyId) {
      continue
    }
    const title = leaf.paneTitle ?? windowTabs.get(leaf.tabId)?.title
    if (title) {
      return title
    }
  }
  return null
}
