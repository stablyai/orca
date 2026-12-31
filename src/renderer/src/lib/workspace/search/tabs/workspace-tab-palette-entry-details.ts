import { agentTypeToIconAgent } from '#shared/agent-status/presentation/agent-type-icon-agent'
import { disambiguatePlainShellTabTitles } from '#shared/workspace-layout/tab-groups/tab-title-resolution'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { resolveTerminalDisplayLabel } from '#shared/workspace-layout/tab-groups/terminal-display-label'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import type { Worktree } from '#shared/worktree/types'
import { resolveOpenTabOccupantAgent } from '@/lib/agent-session/tab-identity/open-tab-occupant-agent'
import {
  resolveWorktreeBranchLabel,
  resolveWorktreeDisplayName
} from '@/lib/workspace/display/worktree-default-display-name'
import {
  hasOpenFileExecutionHostEvidence,
  isOpenFileOwnedByWorktree
} from '@/lib/workspace/ownership/unified-tab-host-ownership'
import { resolvePaletteRepoForWorktree } from '@/lib/workspace/search/palette-repo-resolution'
import { projectedStructuredChatTabName } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import {
  readLiveTabLabel,
  readLiveTerminalTabTitle
} from '@/store/keyed-subscriptions/live-tab-title-store'
import { getEditorDisplayLabel } from '@/store/slices/editor/presentation/editor-labels'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { collectAgentMetadataFromIndex } from './workspace-tab-agent-metadata'
import type { WorkspaceTabBuildScope } from './workspace-tab-palette-build-scope'
import {
  TERMINAL_TYPE_SEARCH_ALIASES,
  type BuildSearchableWorkspaceTabsOptions,
  type SearchableWorkspaceTab,
  type WorkspaceTabContentType
} from './workspace-tab-search-types'

/** What the tabs of one workspace share when they are described. */
type WorktreeTabScope = WorkspaceTabBuildScope & {
  worktree: Worktree
  repoName: string
  worktreeName: string
  branch: string
  /** By tab id; null where two terminals claim the same id. */
  terminalTabs: ReadonlyMap<string, TerminalTab | null>
  disambiguatedTerminals: ReturnType<typeof disambiguatePlainShellTabTitles>
  options: BuildSearchableWorkspaceTabsOptions
}

/** The part of a palette entry that depends on what kind of tab it is. */
type WorkspaceTabDetails = Pick<
  SearchableWorkspaceTab,
  | 'title'
  | 'secondaryText'
  | 'titleSearchText'
  | 'secondarySearchTexts'
  | 'typeSearchAliases'
  | 'document'
  | 'agentMetadata'
  | 'occupantAgent'
>

export function createWorktreeTabScope(
  worktree: Worktree,
  options: BuildSearchableWorkspaceTabsOptions,
  scope: WorkspaceTabBuildScope
): WorktreeTabScope {
  const { repoMap, repoMapByHostIdentity, tabsByWorktree, generatedTitlesEnabled } = options
  const worktreeTerminalTabs = tabsByWorktree[worktree.id] ?? []
  const terminalTabs = new Map<string, TerminalTab | null>()
  for (const terminalTab of worktreeTerminalTabs) {
    terminalTabs.set(terminalTab.id, terminalTabs.has(terminalTab.id) ? null : terminalTab)
  }
  return {
    ...scope,
    worktree,
    repoName:
      resolvePaletteRepoForWorktree(worktree, repoMap, repoMapByHostIdentity)?.displayName ?? '',
    worktreeName: resolveWorktreeDisplayName(worktree),
    branch: resolveWorktreeBranchLabel(worktree),
    terminalTabs,
    disambiguatedTerminals: disambiguatePlainShellTabTitles(
      worktreeTerminalTabs,
      generatedTitlesEnabled
    ),
    options
  }
}

/** Null when the tab's terminal or file cannot be told apart from another's, or is not here. */
export function describeTab(
  tab: Tab & { contentType: WorkspaceTabContentType },
  tabIdentity: string,
  scope: WorktreeTabScope
): WorkspaceTabDetails | null {
  if (tab.contentType === 'terminal') {
    return describeTerminalTab(tab, tabIdentity, scope)
  }
  return tab.contentType === 'agent-session'
    ? describeChatTab(tab, tabIdentity, scope)
    : describeFileTab(tab, tabIdentity, scope)
}

function readTerminalLiveTitle(tab: Tab, terminalTab: TerminalTab | undefined): string {
  return (
    (terminalTab ? readLiveTerminalTabTitle(terminalTab.id, terminalTab.title) : undefined) ??
    readLiveTabLabel(tab.id, tab.label)
  )
}

/** Reads the terminal's own title: the shown one can be a custom name that says nothing about the agent. */
export function terminalOccupantAgent(
  tab: Tab,
  terminalTab: TerminalTab | undefined,
  options: BuildSearchableWorkspaceTabsOptions
): TerminalAgent | null {
  return resolveOpenTabOccupantAgent({
    tabId: tab.entityId,
    title: readTerminalLiveTitle(tab, terminalTab),
    defaultTitle: terminalTab?.defaultTitle,
    launchAgent: terminalTab?.launchAgent,
    layout: options.terminalLayoutsByTabId?.[tab.entityId],
    agentStatusByPaneKey: options.agentStatusByPaneKey,
    sleepingAgentSessionsByPaneKey: options.sleepingAgentSessionsByPaneKey,
    paneForegroundAgentByPaneKey: options.paneForegroundAgentByPaneKey
  })
}

function describeTerminalTab(
  tab: Tab,
  tabIdentity: string,
  scope: WorktreeTabScope
): WorkspaceTabDetails | null {
  const { worktree, worktreeName, branch, repoName, options } = scope
  const terminalTab = scope.terminalTabs.get(tab.entityId)
  if (terminalTab === null) {
    return null
  }
  const liveLabel = readLiveTabLabel(tab.id, tab.label)
  const title = resolveTerminalDisplayLabel({
    tab: { ...tab, label: liveLabel },
    terminalTab: terminalTab ?? null,
    generatedTitlesEnabled: options.generatedTitlesEnabled,
    disambiguatedTitles: scope.disambiguatedTerminals,
    liveTitle: readTerminalLiveTitle(tab, terminalTab),
    fallback: 'Terminal'
  })
  const defaultTitle = terminalTab?.defaultTitle?.trim()
  const defaultTitleAlias =
    defaultTitle && defaultTitle.toLowerCase() !== title.toLowerCase() ? [defaultTitle] : []
  return {
    title,
    secondaryText: '',
    titleSearchText: [title, ...defaultTitleAlias].join(' '),
    secondarySearchTexts: defaultTitleAlias,
    typeSearchAliases: TERMINAL_TYPE_SEARCH_ALIASES,
    document: scope.documentFor(tabIdentity, {
      id: tab.id,
      title,
      secondaryTexts: defaultTitleAlias,
      worktreeName,
      branch,
      repoName,
      typeAliases: TERMINAL_TYPE_SEARCH_ALIASES
    }),
    agentMetadata: collectAgentMetadataFromIndex(
      scope.agentIndex,
      tab.entityId,
      worktree,
      scope.ambiguousWorktreeIds
    ),
    occupantAgent: terminalOccupantAgent(tab, terminalTab, options)
  }
}

function describeChatTab(
  tab: Tab,
  tabIdentity: string,
  { worktreeName, branch, repoName, documentFor, options }: WorktreeTabScope
): WorkspaceTabDetails {
  const title = projectedStructuredChatTabName(tab, options.chatNames)
  return {
    title,
    secondaryText: '',
    titleSearchText: title,
    secondarySearchTexts: [],
    typeSearchAliases: ['chat'],
    document: documentFor(tabIdentity, {
      id: tab.id,
      title,
      secondaryTexts: [],
      worktreeName,
      branch,
      repoName,
      typeAliases: ['chat']
    }),
    agentMetadata: [],
    // Why: a chat records its provider, as the tab strip's icon does.
    occupantAgent:
      agentTypeToIconAgent(tab.agentSessionAgent) ??
      (tab.agentSessionAgent && tab.agentSessionAgent !== 'unknown' ? tab.agentSessionAgent : null)
  }
}

function describeFileTab(
  tab: Tab,
  tabIdentity: string,
  scope: WorktreeTabScope
): WorkspaceTabDetails | null {
  const { worktreeName, branch, repoName, options } = scope
  const files = scope.openFilesById.get(tab.entityId)
  if (files?.length !== 1 || !isFileOfWorktree(files[0], scope)) {
    return null
  }
  const file = files[0]
  const title = getEditorDisplayLabel(file, 'fileName', options.t)
  const hasFilePath = hasWorkspaceFilePath(file)
  return {
    title,
    secondaryText: hasFilePath ? file.relativePath : '',
    titleSearchText: title,
    secondarySearchTexts: hasFilePath ? [file.relativePath, file.filePath] : [],
    document: scope.documentFor(tabIdentity, {
      id: tab.id,
      title,
      secondaryTexts: hasFilePath ? [file.relativePath] : [],
      // The absolute path repeats the workspace folder, so it only proves location.
      ...(hasFilePath ? { containerSecondaryTexts: [file.filePath] } : {}),
      worktreeName,
      branch,
      repoName
    }),
    agentMetadata: [],
    occupantAgent: null
  }
}

function isFileOfWorktree(
  file: OpenFile,
  { worktree, ambiguousWorktreeIds }: WorktreeTabScope
): boolean {
  if (file.worktreeId !== worktree.id) {
    return false
  }
  const needsHostMatch =
    hasOpenFileExecutionHostEvidence(file) || ambiguousWorktreeIds.has(worktree.id)
  return !needsHostMatch || isOpenFileOwnedByWorktree(file, worktree)
}

// Combined diffs and virtual views store display titles in `relativePath`, not workspace file paths.
function hasWorkspaceFilePath(file: Pick<OpenFile, 'mode' | 'diffSource'>): boolean {
  if (file.mode !== 'edit' && file.mode !== 'diff' && file.mode !== 'markdown-preview') {
    return false
  }
  return !(
    file.mode === 'diff' &&
    (file.diffSource === 'combined-all' ||
      file.diffSource === 'combined-uncommitted' ||
      file.diffSource === 'combined-branch' ||
      file.diffSource === 'combined-commit')
  )
}
