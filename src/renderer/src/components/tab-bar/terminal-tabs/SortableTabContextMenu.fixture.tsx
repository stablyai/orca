import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import { FixtureCodeBackdrop } from '../../../component-fixtures/FixtureCodeBackdrop'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { SortableTabContextMenu } from './SortableTabContextMenu'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type {
  ClaudeManagedAccountSummary,
  ClaudeRateLimitAccountsState
} from '../../../../../shared/agent-accounts/managed-account-types'
import type { ClaudeSessionAccount } from '../../../../../shared/agent-accounts/claude/claude-session-move'

const noop = (): void => {}

function makeMenuFixture(color: string | null) {
  return defineFixture({
    width: 320,
    render: () => (
      <div className="relative h-[380px] overflow-hidden bg-background">
        <FixtureCodeBackdrop />
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <button type="button" data-menu-trigger="">
              Tab
            </button>
          </ContextMenuTrigger>
          <SortableTabContextMenu
            open
            tab={{ id: 'tab-1', worktreeId: 'wt-1', color }}
            unifiedTabId="tab-1"
            groupId="group-1"
            isActive
            tabCount={3}
            hasTabsToRight
            hasTabsToLeft={false}
            isPinned={false}
            onActivate={noop}
            onClose={noop}
            onCloseOthers={noop}
            onCloseToRight={noop}
            onCloseToLeft={noop}
            onRenameOpen={noop}
            onSetTabColor={noop}
            onTogglePin={noop}
          />
        </ContextMenu>
      </div>
    ),
    interact: async (frame) => {
      const trigger = frame.querySelector<HTMLButtonElement>('[data-menu-trigger]')
      trigger?.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 16, clientY: 8 })
      )
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
  })
}

export const open = makeMenuFixture(null)
export const openWithSelectedEndColor = makeMenuFixture('#14b8a6')

const LEAF = '7c1d4f2a-9b3e-4c5d-8e6f-0a1b2c3d4e5f'
const PANE_KEY = `tab-1:${LEAF}`
const WORK_HOME = '/home/me/.orca/claude-profiles/work'

const CLAUDE_ACCOUNTS: ClaudeRateLimitAccountsState = {
  accounts: [
    {
      id: 'personal',
      email: 'personal@example.com',
      authMethod: 'subscription-oauth',
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1,
      home: '/home/me/.orca/claude-profiles/personal'
    },
    {
      id: 'work',
      email: 'work@example.com',
      displayName: 'Work',
      authMethod: 'subscription-oauth',
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1,
      home: WORK_HOME
    },
    {
      id: 'side',
      email: 'side-project@example.com',
      authMethod: 'subscription-oauth',
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1,
      needsSignIn: true,
      home: '/home/me/.orca/claude-profiles/side'
    }
  ],
  activeAccountId: 'personal',
  systemDefaultHome: '/home/me/.claude'
}

const teamAccount = (index: number): ClaudeManagedAccountSummary => ({
  id: `team-${index}`,
  email: `team-${index}@example.com`,
  authMethod: 'subscription-oauth',
  createdAt: 1,
  updatedAt: 1,
  lastAuthenticatedAt: 1,
  home: `/home/me/.orca/claude-profiles/team-${index}`
})

const MANY_CLAUDE_ACCOUNTS: ClaudeRateLimitAccountsState = {
  ...CLAUDE_ACCOUNTS,
  accounts: [
    ...CLAUDE_ACCOUNTS.accounts,
    ...Array.from({ length: 37 }, (_, index) => teamAccount(index + 1))
  ]
}

// Main's answer for the pane: Work, with Personal in another organization.
function stubClaudeSessionAccount(): void {
  const runtime = window.api.runtime
  const session: ClaudeSessionAccount = {
    folder: { kind: 'account', accountId: 'work' },
    otherOrganization: ['personal']
  }
  Reflect.set(window.api, 'runtime', {
    ...runtime,
    call: (args: Parameters<typeof runtime.call>[0]) =>
      args.method === 'accounts.claudeSessionAccount'
        ? Promise.resolve({ ok: true, result: session })
        : runtime.call(args)
  })
}

/** The tab's one terminal, running Claude on the Work account when `claude` is set. */
function terminalTabFixture(claude: boolean, accounts = CLAUDE_ACCOUNTS) {
  return defineFixture({
    width: 680,
    store: {
      tabsByWorktree: { 'wt-1': [makeTab({ id: 'tab-1', worktreeId: 'wt-1', ptyId: 'pty-1' })] },
      ptyIdsByTabId: { 'tab-1': ['pty-1'] },
      terminalLayoutsByTabId: {
        'tab-1': {
          root: { type: 'leaf', leafId: LEAF },
          activeLeafId: LEAF,
          expandedLeafId: null,
          ptyIdsByLeafId: { [LEAF]: 'pty-1' }
        }
      },
      agentStatusByPaneKey: acceptedAgentStatuses(
        claude
          ? [
              [
                PANE_KEY,
                {
                  paneKey: PANE_KEY,
                  worktreeId: 'wt-1',
                  agentType: 'claude',
                  state: 'done',
                  prompt: '',
                  updatedAt: 1,
                  stateStartedAt: 1,
                  stateHistory: [],
                  providerSession: {
                    key: 'session_id',
                    id: 'session-1',
                    transcriptPath: `${WORK_HOME}/projects/app/session-1.jsonl`
                  }
                }
              ]
            ]
          : []
      )
    },
    setup: () => {
      Reflect.set(window.api.claudeAccounts, 'list', async () => accounts)
      stubClaudeSessionAccount()
    },
    render: () => (
      <div className="relative h-[420px] overflow-hidden bg-background">
        <FixtureCodeBackdrop />
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <button type="button" data-menu-trigger="">
              Tab
            </button>
          </ContextMenuTrigger>
          <SortableTabContextMenu
            open
            tab={{ id: 'tab-1', worktreeId: 'wt-1', color: null }}
            unifiedTabId="tab-1"
            groupId="group-1"
            isActive
            tabCount={3}
            hasTabsToRight
            hasTabsToLeft={false}
            isPinned={false}
            onActivate={noop}
            onClose={noop}
            onCloseOthers={noop}
            onCloseToRight={noop}
            onCloseToLeft={noop}
            onRenameOpen={noop}
            onSetTabColor={noop}
            onTogglePin={noop}
          />
        </ContextMenu>
      </div>
    ),
    interact: async (frame) => {
      await setRendererUiLanguage('en')
      frame.querySelector<HTMLButtonElement>('[data-menu-trigger]')?.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 16,
          clientY: 8
        })
      )
      await new Promise((resolve) => setTimeout(resolve, 300))
      const trigger = Array.from(
        frame.ownerDocument.querySelectorAll<HTMLElement>('[data-slot="context-menu-sub-trigger"]')
      ).find((element) => element.textContent?.includes('Claude account'))
      trigger?.focus()
      trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
  })
}

/** A Claude terminal's tab: Claude account names Work, lists the other accounts, and disables
 *  Personal, which is in another organization. */
export const claudeTerminal = terminalTabFixture(true)

/** A terminal that never ran Claude has no Claude account row. */
export const plainTerminal = terminalTabFixture(false)

/** 40 accounts, taller than the window: the submenu stops at its edge and scrolls the rest. */
export const claudeTerminalManyAccounts = terminalTabFixture(true, MANY_CLAUDE_ACCOUNTS)
