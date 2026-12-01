import { useRef, useState } from 'react'
import { PanelRight, X } from 'lucide-react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { TerminalQuickCommand } from '../../../../../shared/terminal/quick-commands/terminal-quick-command-types'
import { TabBarQuickCommandsButton } from './TabBarQuickCommandsButton'
import { TabGroupPaneActionsMenu } from '../../tab-group/panel/TabGroupPaneActionsMenu'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'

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

function storeWithCommands(commands: TerminalQuickCommand[]) {
  return {
    repos: [FIXTURE_REPO],
    activeWorktreeId: WORKTREE_ID,
    activeGroupIdByWorktree: { [WORKTREE_ID]: GROUP_ID },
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
  hasSplitGroups = false
}: {
  hasSplitGroups?: boolean
}): React.JSX.Element {
  const quickCommandsSlotRef = useRef<HTMLDivElement>(null)
  const [paneActionsOpen, setPaneActionsOpen] = useState(false)
  return (
    <ConfirmationDialogProvider>
      <div className="bg-background">
        <div
          className="h-(--workspace-tab-row-height) border-b border-border bg-tab-bar"
          data-tab-group-strip-id={GROUP_ID}
          data-worktree-id={WORKTREE_ID}
        >
          <div className="flex h-full items-stretch pr-1">
            <div className="@container/tab-strip group/tab-strip-row flex min-w-0 flex-1 items-stretch">
              <div className="flex min-w-10 flex-1 items-center gap-1.5 px-2.5 text-[12px] text-foreground">
                <span className="truncate font-medium">Terminal 1</span>
              </div>
              <div className="flex min-w-0 items-center gap-0.5 overflow-hidden pl-1.5 pr-0.5">
                <div
                  ref={quickCommandsSlotRef}
                  className="contents @max-[163px]/tab-strip:invisible @max-[163px]/tab-strip:absolute @max-[163px]/tab-strip:end-0 @max-[163px]/tab-strip:top-0 @max-[163px]/tab-strip:block"
                >
                  <TabBarQuickCommandsButton
                    worktreeId={WORKTREE_ID}
                    groupId={GROUP_ID}
                    isFocused={true}
                    overflowMenuOpen={paneActionsOpen}
                    onOverflowMenuOpenChange={setPaneActionsOpen}
                  />
                </div>
                <div className="contents @max-[114px]/tab-strip:hidden">
                  <TabGroupPaneActionsMenu
                    isFocused={true}
                    onCloseGroup={hasSplitGroups ? () => {} : undefined}
                    hasQuickCommandsTarget={true}
                    open={paneActionsOpen}
                    onOpenChange={setPaneActionsOpen}
                    worktreeId={WORKTREE_ID}
                    groupId={GROUP_ID}
                    quickCommandsSlotRef={quickCommandsSlotRef}
                  />
                </div>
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
  width: 480,
  store: storeWithCommands([]),
  render: () => <TabStripToolbarHarness />
})

export const emptyMenuOpen = defineFixture({
  width: 480,
  store: storeWithCommands([]),
  render: () => <TabStripToolbarHarness />,
  interact: (frame) => openDropdownTrigger(frame, '[data-pane-actions-menu-trigger]')
})

export const oneCommand = defineFixture({
  width: 480,
  store: storeWithCommands(ONE_COMMAND),
  render: () => <TabStripToolbarHarness />
})

export const oneCommandMenuOpen = defineFixture({
  width: 480,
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

export const manyCommandsMenuOpen = defineFixture({
  width: 480,
  store: storeWithCommands(MANY_COMMANDS),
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
  width: 480,
  store: storeWithCommands(ONE_COMMAND),
  render: () => <TabStripToolbarHarness hasSplitGroups={true} />,
  interact: (frame) => openDropdownTrigger(frame, '[data-pane-actions-menu-trigger]')
})
