import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { resolveTerminalTabTitle } from '../../../../../shared/workspace-layout/tab-groups/tab-title-resolution'
import { stripLeadingAgentTitleDecoration } from '../../../../../shared/agent-status/title/agent-title-decoration'

/** Terminal panes always carry a reserved title row so header actions never overlap row-one TUI content; ephemeral inline terminals omit it. */
export function showsPaneHeaders(args: { showSplitButton?: boolean }): boolean {
  return args.showSplitButton !== false
}

/** A lone pane sits right under its tab, which already shows its title, agent icon and activity. */
export function isPaneNamedByTab(paneCount: number): boolean {
  return paneCount <= 1
}

/** The user titles pane headers draw; a lone pane's is left out while its tab shows the same text. */
export function paneHeaderUserTitles({
  paneTitles,
  paneCount,
  terminalTab,
  generatedTitlesEnabled
}: {
  paneTitles: Readonly<Record<number, string>>
  paneCount: number
  /** Carries the live title whenever a pane has a user title. */
  terminalTab: TerminalTab | null
  generatedTitlesEnabled: boolean
}): Readonly<Record<number, string>> {
  if (!terminalTab || !isPaneNamedByTab(paneCount)) {
    return paneTitles
  }
  const tabTitle = stripLeadingAgentTitleDecoration(
    resolveTerminalTabTitle(terminalTab, generatedTitlesEnabled)
  )
  return Object.values(paneTitles).includes(tabTitle) ? {} : paneTitles
}
