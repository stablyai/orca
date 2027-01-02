import { gitGraphSupport, openGitGraph } from '@/lib/source-control/graph/git-graph-tab'
import {
  openPullRequestTab,
  pullRequestTabScope
} from '@/lib/source-control/review/pull-request-tab'
import {
  GitGraph,
  GitPullRequest,
  FileText,
  FolderPlus,
  Globe,
  Columns2,
  Play,
  SquareTerminal,
  SunMoon,
  Trash2
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { CmdJQuickActionAvailability, CmdJQuickActionContext } from './quick-action-context'
import {
  getCurrentWorkspaceActionAvailability,
  getBrowserWorkspaceActionAvailability,
  getWorkspaceScopedActionAvailability
} from './quick-action-context'
import { returnToTerminalView } from '@/components/app-rail/app-rail-navigation'
import { leaveSettingsThen } from '@/components/settings/page/settings-leave-guard'
import { isModalShownBehindPalette } from '@/lib/overlay-interaction/visible-overlay'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { getAppQuickActions } from './app-quick-actions'
import { getNativeChatSplitQuickActions } from './native-chat-split-quick-actions'
import { toggleLightDarkTheme } from '@/lib/app-commands/toggle-light-dark-theme'
import { getEditorReloadQuickAction } from './editor-reload-quick-action'

type CmdJQuickActionRunResult =
  | { status: 'ok' }
  | {
      status: 'unavailable'
      reason: Exclude<CmdJQuickActionAvailability, { available: true }>['reason']
    }

export type CmdJQuickAction = {
  id: string
  kind: 'action'
  title: string
  description: string
  icon: LucideIcon
  verbKeywords: string[]
  /** Query-bound actions must still match the live input when selected. */
  disabled?: boolean
  sourceQuery?: string
  isAvailable: (ctx: CmdJQuickActionContext) => CmdJQuickActionAvailability
  run: (ctx: CmdJQuickActionContext) => Promise<CmdJQuickActionRunResult>
}

export const CREATE_WORKSPACE_QUICK_ACTION_ID = 'create-workspace'

function workspaceActionAvailability(ctx: CmdJQuickActionContext): CmdJQuickActionAvailability {
  return getWorkspaceScopedActionAvailability(ctx)
}

function currentWorkspaceActionAvailability(
  ctx: CmdJQuickActionContext
): CmdJQuickActionAvailability {
  return getCurrentWorkspaceActionAvailability(ctx)
}

/** A tab opened behind another page looks like nothing happened; Settings asks about unsaved text first. */
async function runInWorkspaceView(run: () => void | Promise<void>): Promise<void> {
  // Leaving the page would drop what its open dialog holds unsaved.
  if (useAppStore.getState().activeView !== 'terminal' && isModalShownBehindPalette()) {
    await run()
    return
  }
  let shown = false
  await leaveSettingsThen(
    () => useAppStore.getState().activeView === 'settings',
    () => {
      returnToTerminalView({ getState: useAppStore.getState, setState: useAppStore.setState })
      shown = true
    }
  )
  if (shown) {
    await run()
  }
}

export async function runWorkspaceAction(
  ctx: CmdJQuickActionContext,
  run: (groupId: string) => Promise<void>
): Promise<CmdJQuickActionRunResult> {
  const availability = workspaceActionAvailability(ctx)
  if (!availability.available) {
    return { status: 'unavailable', reason: availability.reason }
  }
  const groupId = ctx.activeGroupId
  if (!groupId) {
    return { status: 'unavailable', reason: 'no-active-group' }
  }
  await runInWorkspaceView(() => run(groupId))
  return { status: 'ok' }
}

export async function runBrowserWorkspaceAction(
  ctx: CmdJQuickActionContext,
  run: (groupId: string) => Promise<void>
): Promise<CmdJQuickActionRunResult> {
  const availability = getBrowserWorkspaceActionAvailability(ctx)
  if (!availability.available) {
    return { status: 'unavailable', reason: availability.reason }
  }
  return runWorkspaceAction(ctx, run)
}

// Keep context-heavy imports in Settings, where explanatory UI and failure states fit.
export const getCmdJQuickActions = createLocalizedCatalog((): CmdJQuickAction[] => [
  {
    id: 'open-pull-request',
    kind: 'action',
    title: translate('pullRequestTab.openAction', 'Open pull request'),
    description: '',
    icon: GitPullRequest,
    verbKeywords: ['open pull request', 'pull request', 'pr', 'checks'],
    isAvailable: (ctx) =>
      ctx.activeWorktreeId && pullRequestTabScope(ctx.activeWorktreeId) !== null
        ? { available: true }
        : { available: false, reason: 'no-active-workspace' },
    run: async (ctx) => {
      const worktreeId = ctx.activeWorktreeId
      if (!worktreeId || pullRequestTabScope(worktreeId) === null) {
        return { status: 'unavailable', reason: 'no-active-workspace' }
      }
      await runInWorkspaceView(() => void openPullRequestTab(worktreeId))
      return { status: 'ok' }
    }
  },
  {
    id: 'git-graph',
    kind: 'action',
    title: translate('gitGraph.title', 'Git Graph'),
    description: '',
    icon: GitGraph,
    verbKeywords: ['git graph', 'commit history', 'branches'],
    isAvailable: (ctx) =>
      ctx.activeWorktreeId && gitGraphSupport(ctx.activeWorktreeId) === true
        ? { available: true }
        : { available: false, reason: 'loading' },
    run: async (ctx) => {
      const worktreeId = ctx.activeWorktreeId
      if (!worktreeId || gitGraphSupport(worktreeId) !== true) {
        return { status: 'unavailable', reason: 'loading' }
      }
      await runInWorkspaceView(() => openGitGraph(worktreeId))
      return { status: 'ok' }
    }
  },
  {
    id: 'new-browser-tab',
    kind: 'action',
    title: translate('auto.components.cmd.j.quick.actions.892bfa9339', 'New Browser Tab'),
    description: translate(
      'auto.components.cmd.j.quick.actions.784812ca24',
      'Open a browser tab in the active workspace.'
    ),
    icon: Globe,
    verbKeywords: [
      translate('auto.components.cmd.j.quick.actions.verbs.newBrowser', 'new browser'),
      translate('auto.components.cmd.j.quick.actions.verbs.newBrowserTab', 'new browser tab'),
      translate('auto.components.cmd.j.quick.actions.verbs.openBrowser', 'open browser'),
      translate('auto.components.cmd.j.quick.actions.verbs.browserTab', 'browser tab')
    ],
    isAvailable: getBrowserWorkspaceActionAvailability,
    run: (ctx) => runBrowserWorkspaceAction(ctx, ctx.openNewBrowserTab)
  },
  {
    id: 'new-browser-tab-split-right',
    kind: 'action',
    title: translate(
      'auto.components.cmd.j.quick.actions.newBrowserTabSplitRight',
      'New Browser Tab in Right Split'
    ),
    description: translate(
      'auto.components.cmd.j.quick.actions.newBrowserTabSplitRightDescription',
      'Open a browser tab in a new split to the right.'
    ),
    icon: Columns2,
    verbKeywords: [
      translate('auto.components.cmd.j.quick.actions.verbs.browserRight', 'browser right'),
      translate('auto.components.cmd.j.quick.actions.verbs.splitBrowser', 'split browser'),
      translate('auto.components.cmd.j.quick.actions.verbs.browserSplit', 'browser split')
    ],
    isAvailable: getBrowserWorkspaceActionAvailability,
    run: (ctx) =>
      runBrowserWorkspaceAction(ctx, (groupId) => ctx.openNewBrowserTab(groupId, 'right'))
  },
  {
    id: 'new-markdown-file',
    kind: 'action',
    title: translate('auto.components.cmd.j.quick.actions.25349b66fc', 'New Markdown File'),
    description: translate(
      'auto.components.cmd.j.quick.actions.f2a1b33f8d',
      'Create an untitled markdown file in the active workspace.'
    ),
    icon: FileText,
    verbKeywords: [
      translate('auto.components.cmd.j.quick.actions.verbs.newMarkdown', 'new markdown'),
      translate('auto.components.cmd.j.quick.actions.verbs.newMarkdownFile', 'new markdown file'),
      translate('auto.components.cmd.j.quick.actions.verbs.newMark', 'new mark'),
      translate('auto.components.cmd.j.quick.actions.verbs.newFile', 'new file'),
      translate('auto.components.cmd.j.quick.actions.verbs.markdownFile', 'markdown file')
    ],
    isAvailable: workspaceActionAvailability,
    run: (ctx) => runWorkspaceAction(ctx, ctx.openNewMarkdownFile)
  },
  {
    id: 'new-terminal-tab',
    kind: 'action',
    title: translate('auto.components.cmd.j.quick.actions.34980395d4', 'New Terminal Tab'),
    description: translate(
      'auto.components.cmd.j.quick.actions.f70812764a',
      'Open a terminal tab in the active workspace.'
    ),
    icon: SquareTerminal,
    verbKeywords: [
      translate('auto.components.cmd.j.quick.actions.verbs.newTerminal', 'new terminal'),
      translate('auto.components.cmd.j.quick.actions.verbs.newTerminalTab', 'new terminal tab'),
      translate('auto.components.cmd.j.quick.actions.verbs.newShell', 'new shell'),
      translate('auto.components.cmd.j.quick.actions.verbs.terminalTab', 'terminal tab')
    ],
    isAvailable: workspaceActionAvailability,
    run: (ctx) => runWorkspaceAction(ctx, ctx.openNewTerminalTab)
  },
  ...getNativeChatSplitQuickActions(),
  getEditorReloadQuickAction(),
  {
    id: CREATE_WORKSPACE_QUICK_ACTION_ID,
    kind: 'action',
    title: translate('auto.components.cmd.j.quick.actions.52ac9da671', 'Create Worktree'),
    description: translate(
      'auto.components.cmd.j.quick.actions.0b1f25f796',
      'Start a new worktree.'
    ),
    icon: FolderPlus,
    verbKeywords: [
      translate('auto.components.cmd.j.quick.actions.verbs.createWorktree', 'create worktree'),
      translate('auto.components.cmd.j.quick.actions.verbs.addWorktree', 'add worktree'),
      translate('auto.components.cmd.j.quick.actions.verbs.newWorktree', 'new worktree')
    ],
    isAvailable: () => ({ available: true }),
    run: async (ctx) => {
      ctx.openCreateWorkspace()
      return { status: 'ok' }
    }
  },
  {
    id: 'delete-workspace',
    kind: 'action',
    title: translate('auto.components.cmd.j.quick.actions.9537b910fe', 'Delete Worktree'),
    description: translate(
      'auto.components.cmd.j.quick.actions.54853d52a2',
      'Delete the current worktree.'
    ),
    icon: Trash2,
    verbKeywords: [
      translate('auto.components.cmd.j.quick.actions.verbs.deleteWorktree', 'delete worktree'),
      translate(
        'auto.components.cmd.j.quick.actions.verbs.deleteCurrentWorktree',
        'delete current worktree'
      ),
      translate('auto.components.cmd.j.quick.actions.verbs.removeWorktree', 'remove worktree'),
      translate('auto.components.cmd.j.quick.actions.verbs.trashWorktree', 'trash worktree')
    ],
    isAvailable: currentWorkspaceActionAvailability,
    run: async (ctx) => {
      const availability = currentWorkspaceActionAvailability(ctx)
      if (!availability.available) {
        return { status: 'unavailable', reason: availability.reason }
      }
      ctx.deleteActiveWorkspace()
      return { status: 'ok' }
    }
  },
  {
    id: 'add-quick-command',
    kind: 'action',
    title: translate('auto.components.cmd.j.quick.actions.a43ab56fc1', 'Add Quick Command'),
    description: translate(
      'auto.components.cmd.j.quick.actions.c884a6398e',
      'Create a saved terminal command.'
    ),
    icon: Play,
    verbKeywords: [
      translate('auto.components.cmd.j.quick.actions.verbs.addQuickCommand', 'add quick command'),
      translate('auto.components.cmd.j.quick.actions.verbs.newQuickCommand', 'new quick command')
    ],
    isAvailable: () => ({ available: true }),
    run: async (ctx) => {
      ctx.openAddQuickCommand()
      return { status: 'ok' }
    }
  },
  {
    id: 'toggle-light-dark-theme',
    kind: 'action',
    title: translate('keybindings.title.appearanceToggleTheme', 'Toggle light/dark theme'),
    description: translate('toggleTheme.description', 'Switch Orca between light and dark.'),
    icon: SunMoon,
    verbKeywords: [
      translate('toggleTheme.verbs.toggleTheme', 'toggle theme'),
      translate('toggleTheme.verbs.switchTheme', 'switch theme'),
      translate('toggleTheme.verbs.darkMode', 'dark mode'),
      translate('toggleTheme.verbs.lightMode', 'light mode')
    ],
    isAvailable: () => ({ available: true }),
    run: async () => {
      toggleLightDarkTheme()
      return { status: 'ok' }
    }
  },
  ...getAppQuickActions()
])
