import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { PaletteDocument } from '../../../../../../shared/palette-match/palette-document'
import type {
  Tab,
  TabContentType,
  TabGroup,
  WorkspaceVisibleTabType
} from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { PaneForegroundAgentEntry } from '@/store/slices/agent-status/pane-authority/pane-foreground-agent'
import type {
  TerminalLayoutSnapshot,
  TerminalTab
} from '../../../../../../shared/workspace-layout/terminal-tab-types'
import type { TerminalAgent } from '../../../../../../shared/agent-status/identity/terminal-agent'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { AgentMetadata, WorkspaceTabAgentMetadataState } from './workspace-tab-agent-metadata'
import type { StructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import type { Translate } from '@/i18n/use-translate'
import './workspace-tab-palette-entry-builder'
import './workspace-tab-palette-results'

export type WorkspaceTabContentType = Exclude<TabContentType, 'browser' | 'simulator'>

export type SearchableWorkspaceTab = {
  tab: Tab & { contentType: WorkspaceTabContentType }
  worktree: Worktree
  repoName: string
  worktreeSortIndex: number
  groupSortIndex: number
  tabSortIndex: number
  title: string
  secondaryText: string
  titleSearchText: string
  secondarySearchTexts: string[]
  /**
   * Search-only type labels (e.g. "terminal tab"). Matched without writing into
   * the row secondary — the content icon already conveys type.
   */
  typeSearchAliases?: readonly string[]
  /** Normalized field index, built once per entry rather than per keystroke. */
  document: PaletteDocument
  agentMetadata: AgentMetadata[]
  /** Confident occupant for the row icon; null when the pane is a plain shell. */
  occupantAgent: TerminalAgent | null
  /** Set when this tab comes from the cross-window overview and lives in another window. */
  ownerWindowKey?: string
  isCurrentTab: boolean
  isCurrentWorktree: boolean
}

// Keep terminal type aliases searchable but undisplayed; icons already communicate type.
export const TERMINAL_TYPE_SEARCH_ALIASES = ['terminal tab', 'terminal'] as const

export type BuildSearchableWorkspaceTabsOptions = WorkspaceTabAgentMetadataState & {
  worktrees: readonly Worktree[]
  ownershipWorktrees?: readonly Pick<Worktree, 'id'>[]
  repoMap: ReadonlyMap<string, { displayName?: string | null }>
  repoMapByHostIdentity?: ReadonlyMap<string, { displayName?: string | null }>
  worktreeOrder: ReadonlyMap<string, number>
  unifiedTabsByWorktree: Record<string, readonly Tab[] | undefined>
  tabsByWorktree: Record<string, readonly TerminalTab[] | undefined>
  openFiles: readonly OpenFile[]
  activeGroupIdByWorktree: Record<string, string | undefined>
  groupsByWorktree: Record<string, readonly TabGroup[] | undefined>
  activeWorktreeId: string | null
  activeWorkspaceExecutionHostId?: ExecutionHostId | null
  activeTabType: WorkspaceVisibleTabType
  activeTabId: string | null
  activeTabIdByWorktree: Record<string, string | null | undefined>
  activeFileId: string | null
  activeFileIdByWorktree: Record<string, string | null | undefined>
  activeTabTypeByWorktree: Record<string, WorkspaceVisibleTabType | undefined>
  generatedTitlesEnabled: boolean
  /** Chat names as the tab strip shows them, so a renamed chat is found by its new name. */
  chatNames: StructuredChatTabNames
  terminalLayoutsByTabId?: Record<string, TerminalLayoutSnapshot | undefined>
  paneForegroundAgentByPaneKey?: Record<string, PaneForegroundAgentEntry>
  t?: Translate
}
