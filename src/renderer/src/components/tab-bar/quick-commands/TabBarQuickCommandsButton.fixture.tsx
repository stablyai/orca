import { PanelRight, X } from 'lucide-react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { TerminalQuickCommand } from '../../../../../shared/terminal/quick-commands/terminal-quick-command-types'
import { TabGroupStripActions } from '../../tab-group/panel/TabGroupStripActions'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'

const REPO_ID = 'repo-fixture'
const WORKTREE_ID = `${REPO_ID}::/tmp/repo-fixture`
const GROUP_ID = 'group-fixture'

const FIXTURE_REPO = {
  id: REPO_ID,
  path: '/tmp/repo-fixture',
  displayName: 'orca-fixture',
  badgeColor: '#3b82f6',
  addedAt: 0,
  kind: 'git' as const
}

const ONE_COMMAND: TerminalQuickCommand[] = [
  {
    id: 'cmd-1',
    label: 'Start dev server',
    command: 'pnpm dev',
    appendEnter: true,
    scope: { type: 'repo', repoId: REPO_ID }
  }
]

const MANY_COMMANDS: TerminalQuickCommand[] = Array.from({ length: 20 }, (_, index) => ({
  id: `cmd-${index + 1}`,
  label:
    index === 0
      ? 'Start dev server'
      : index === 1
        ? 'Run unit tests'
        : index === 2
          ? 'Typecheck web'
          : `Workspace script ${index + 1}`,
  command:
    index === 0
      ? 'pnpm dev'
      : index === 1
        ? 'pnpm test --maxWorkers=2'
        : index === 2
          ? 'pnpm tc:web'
          : `pnpm run task:${index + 1}`,
  appendEnter: true,
  scope: index < 14 ? { type: 'repo', repoId: REPO_ID } : { type: 'global' }
}))

function storeWithCommands(commands: TerminalQuickCommand[], recentCommandId?: string) {
  const recentQuickCommandIdByGroup: Record<string, string> = recentCommandId
    ? { [GROUP_ID]: recentCommandId }
    : {}
  return {
    repos: [FIXTURE_REPO],
    activeWorktreeId: WORKTREE_ID,
    activeGroupIdByWorktree: { [WORKTREE_ID]: GROUP_ID },
    recentQuickCommandIdByGroup,
    settings: {
      ...getDefaultSettings('/tmp'),
      terminalQuickCommands: commands
    }
  }
}

async function openDropdownTrigger(frame: HTMLElement, selector: string): Promise<void> {
  await new Promise(requestAnimationFrame)
  const trigger = frame.querySelector<HTMLButtonElement>(selector)
  if (!trigger) {
    throw new Error(`Missing trigger ${selector}`)
  }
  trigger.dispatchEvent(
    new PointerEvent('pointerdown', {
      bubbles: true,
      cancelable: true,
      button: 0,
      pointerType: 'mouse'
    })
  )
  for (let attempt = 0; attempt < 20; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 40))
    if (frame.ownerDocument.querySelector('[role="menu"]')) {
      return
    }
  }
  throw new Error(`Dropdown menu did not open for ${selector}`)
}

function TabStripToolbarHarness({
  hasSplitGroups = false,
  worktreeId = WORKTREE_ID,
  tabTitle = 'Terminal 1'
}: {
  hasSplitGroups?: boolean
  worktreeId?: string
  tabTitle?: string
}): React.JSX.Element {
  return (
    <ConfirmationDialogProvider>
      <div className="bg-background">
        <div
          className="h-(--workspace-tab-row-height) border-b border-border bg-tab-bar"
          data-tab-group-strip-id={GROUP_ID}
          data-worktree-id={worktreeId}
        >
          <div className="flex h-full items-stretch pr-1">
            <div className="@container/tab-strip group/tab-strip-row flex min-w-0 flex-1 items-stretch">
              <div className="flex min-w-10 flex-1 items-center gap-1.5 px-2.5 text-[12px] text-foreground">
                <span className="truncate font-medium">{tabTitle}</span>
              </div>
              <TabGroupStripActions
                worktreeId={worktreeId}
                groupId={GROUP_ID}
                isFocused={true}
                hasSplitGroups={hasSplitGroups}
                onCloseGroup={hasSplitGroups ? () => {} : undefined}
              />
              <div className="flex items-center gap-0.5 pr-0.5">
                <button
                  type="button"
                  aria-label="Toggle right sidebar"
                  className="my-auto flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                >
                  <PanelRight className="size-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="Close"
                  className="my-auto flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                >
                  <X className="size-3.5" />
                </button>
              </div>
            </div>
          </div>
        </div>
        <div className="h-14 px-3 py-2 font-mono text-[11px] text-muted-foreground">$ _</div>
      </div>
    </ConfirmationDialogProvider>
  )
}

export const empty = defineFixture({
  width: 560,
  store: storeWithCommands([]),
  render: () => <TabStripToolbarHarness />
})

export const emptyMenuOpen = defineFixture({
  width: 560,
  store: storeWithCommands([]),
  render: () => <TabStripToolbarHarness />,
  interact: (frame) => openDropdownTrigger(frame, '[data-pane-actions-menu-trigger]')
})

export const oneCommand = defineFixture({
  width: 560,
  store: storeWithCommands(ONE_COMMAND),
  render: () => <TabStripToolbarHarness />
})

export const oneCommandMenuOpen = defineFixture({
  width: 560,
  store: storeWithCommands(ONE_COMMAND),
  render: () => <TabStripToolbarHarness />,
  interact: async (frame) => {
    await openDropdownTrigger(frame, '[data-quick-commands-trigger]')
    for (let attempt = 0; attempt < 20; attempt++) {
      if (frame.ownerDocument.querySelector('[role="option"]')) {
        return
      }
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
  }
})

export const manyCommandsLastUsed = defineFixture({
  width: 560,
  store: storeWithCommands(MANY_COMMANDS, 'cmd-2'),
  render: () => <TabStripToolbarHarness />
})

export const manyCommandsMenuOpen = defineFixture({
  width: 560,
  store: storeWithCommands(MANY_COMMANDS, 'cmd-2'),
  render: () => <TabStripToolbarHarness />,
  interact: async (frame) => {
    await openDropdownTrigger(frame, '[data-quick-commands-trigger]')
    for (let attempt = 0; attempt < 20; attempt++) {
      if (frame.ownerDocument.querySelector('input[placeholder*="Search"]')) {
        return
      }
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
  }
})

export const compactWithCommands = defineFixture({
  width: 360,
  store: storeWithCommands(ONE_COMMAND),
  render: () => <TabStripToolbarHarness />
})

export const narrowEmpty = defineFixture({
  width: 160,
  store: storeWithCommands([]),
  render: () => <TabStripToolbarHarness />
})

export const narrowWithCommands = defineFixture({
  width: 160,
  store: storeWithCommands(ONE_COMMAND),
  render: () => <TabStripToolbarHarness />,
  interact: (frame) => openDropdownTrigger(frame, '[data-pane-actions-menu-trigger]')
})

export const splitPaneWithCommands = defineFixture({
  width: 560,
  store: storeWithCommands(ONE_COMMAND),
  render: () => <TabStripToolbarHarness hasSplitGroups={true} />,
  interact: (frame) => openDropdownTrigger(frame, '[data-pane-actions-menu-trigger]')
})

const BOT_HOME: FolderWorkspace = {
  id: 'fw-release-helper',
  projectGroupId: 'bots',
  name: 'Release helper',
  folderPath: '/tmp/release-helper',
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0,
  createdAt: 0,
  updatedAt: 0
}
const BOT_PAGE_ID = folderWorkspaceKey(BOT_HOME.id)

function botPageStore(commands: TerminalQuickCommand[]) {
  return {
    ...storeWithCommands(commands),
    folderWorkspaces: [BOT_HOME],
    activeWorktreeId: BOT_PAGE_ID,
    activeGroupIdByWorktree: { [BOT_PAGE_ID]: GROUP_ID }
  }
}

const BOT_COMMANDS: TerminalQuickCommand[] = [
  {
    id: 'cmd-studio',
    label: 'Open Studio',
    command: 'pnpm studio',
    appendEnter: true,
    scope: { type: 'repo', repoId: BOT_PAGE_ID }
  },
  {
    id: 'cmd-status',
    label: 'Git status',
    command: 'git status',
    appendEnter: true,
    scope: { type: 'global' }
  }
]

export const botPageEmptyMenuOpen = defineFixture({
  width: 560,
  store: botPageStore([]),
  render: () => <TabStripToolbarHarness worktreeId={BOT_PAGE_ID} tabTitle="Home" />,
  interact: (frame) => openDropdownTrigger(frame, '[data-pane-actions-menu-trigger]')
})

export const botPageCommands = defineFixture({
  width: 560,
  store: botPageStore(BOT_COMMANDS),
  render: () => <TabStripToolbarHarness worktreeId={BOT_PAGE_ID} tabTitle="Home" />
})

export const botPageCommandsMenuOpen = defineFixture({
  width: 560,
  store: botPageStore(BOT_COMMANDS),
  render: () => <TabStripToolbarHarness worktreeId={BOT_PAGE_ID} tabTitle="Home" />,
  interact: (frame) => openDropdownTrigger(frame, '[data-quick-commands-trigger]')
})
