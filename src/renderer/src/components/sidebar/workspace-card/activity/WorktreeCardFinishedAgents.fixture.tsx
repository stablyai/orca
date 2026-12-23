import { useAppStore } from '@/store'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { ConfirmationDialogProvider } from '../../../dismiss/confirmation/confirmation-dialog'
import WorktreeContextMenu from '../../workspace-actions/context-menu/WorktreeContextMenu'
import WorktreeCardAgents from './WorktreeCardAgents'
import {
  clearWorktreeAgentExpansionStateForTests,
  seedWorktreeAgentExpansionStateForTests
} from './worktree-card-agents-expansion-state'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import type { Worktree } from '../../../../../../shared/worktree/types'

const now = Date.now()
const MINUTE = 60_000
const LEAF = '11111111-1111-4111-8111-111111111111'
const repo: Repo = {
  id: 'demo',
  path: '/preview/demo',
  displayName: 'demo',
  badgeColor: '',
  addedAt: 1
}
const worktree: Worktree = {
  id: 'demo::/preview/demo/feature',
  repoId: repo.id,
  path: '/preview/demo/feature',
  displayName: 'Feature',
  branch: 'feature',
  head: 'abc123',
  isBare: false,
  isMainWorktree: false,
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 1
}

type Seed = {
  tab: string
  agentType: AgentStatusEntry['agentType']
  state: 'working' | 'done'
  prompt: string
  ago: number
  /** 'pty': live terminal; 'tab': the tab outlived its PTY; 'remote': an SSH host's closed pane. */
  holder: 'pty' | 'tab' | 'remote'
}
// The issue's two ghost shapes (a remote pane closed by `orca terminal close`, an automation tab
// whose PTY ended) beside one live working agent.
const SEEDS: Seed[] = [
  {
    tab: 'live',
    agentType: 'claude',
    state: 'working',
    prompt: 'Refactor the parser',
    ago: 3,
    holder: 'pty'
  },
  {
    tab: 'closed-a',
    agentType: 'grok',
    state: 'done',
    prompt: 'Write release notes',
    ago: 42,
    holder: 'remote'
  },
  {
    tab: 'closed-b',
    agentType: 'codex',
    state: 'done',
    prompt: 'Fix flaky test',
    ago: 95,
    holder: 'tab'
  }
]

function seed(): void {
  clearWorktreeAgentExpansionStateForTests()
  seedWorktreeAgentExpansionStateForTests(worktree.id, {
    expandedLineageParents: new Set(),
    expandedIdleChildGroups: new Set(),
    compactRootListExpanded: true
  })
  const tabs: TerminalTab[] = []
  const entries: [string, AgentStatusEntry][] = []
  SEEDS.forEach((s, index) => {
    const paneKey = `${s.tab}:${LEAF}`
    if (s.holder !== 'remote') {
      tabs.push({
        id: s.tab,
        ptyId: s.holder === 'pty' ? `pty-${s.tab}` : null,
        worktreeId: worktree.id,
        title: s.agentType === 'claude' ? 'Claude' : 'Codex',
        customTitle: null,
        color: null,
        sortOrder: index,
        createdAt: now
      })
    }
    const at = now - s.ago * MINUTE
    entries.push([
      paneKey,
      {
        paneKey,
        worktreeId: worktree.id,
        tabId: s.tab,
        agentType: s.agentType,
        state: s.state,
        prompt: s.prompt,
        updatedAt: at,
        stateStartedAt: at,
        stateHistory: [],
        ...(s.holder === 'remote' ? { connectionId: 'ssh-mini' } : {})
      }
    ])
  })
  useAppStore.setState({
    tabsByWorktree: { [worktree.id]: tabs },
    ptyIdsByTabId: { live: ['pty-live'] },
    agentStatusByPaneKey: acceptedAgentStatuses(entries)
  })
}

const base = {
  width: 320,
  store: {
    agentActivityDisplayMode: 'compact' as const,
    repos: [repo],
    worktreesByRepo: { [repo.id]: [worktree] }
  },
  setup: seed,
  render: () => (
    <ConfirmationDialogProvider>
      <div className="h-[360px] bg-sidebar p-2 text-sidebar-foreground">
        <WorktreeContextMenu worktree={worktree}>
          <WorktreeCardAgents worktreeId={worktree.id} executionHostId={worktree.hostId} />
        </WorktreeContextMenu>
      </div>
    </ConfirmationDialogProvider>
  )
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 300))
const doneRow = (frame: HTMLElement) =>
  frame.querySelector<HTMLElement>(`[data-agent-pane-key="closed-a:${LEAF}"]`)
const menuItem = (frame: HTMLElement, label: string) =>
  Array.from(frame.ownerDocument.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((item) =>
    item.textContent?.startsWith(label)
  )
async function openRowMenu(frame: HTMLElement): Promise<void> {
  const row = doneRow(frame)
  const box = row?.getBoundingClientRect()
  row?.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: (box?.left ?? 0) + 40,
      clientY: (box?.top ?? 0) + 8
    })
  )
  await settle()
}

export const ghostRows = defineFixture(base)

export const dismissButton = defineFixture({
  ...base,
  interact: async (frame) => {
    doneRow(frame)?.querySelector<HTMLElement>('button[aria-label="Dismiss agent"]')?.focus()
    await settle()
  }
})

export const rowMenu = defineFixture({ ...base, interact: openRowMenu })

export const afterDismiss = defineFixture({
  ...base,
  interact: async (frame) => {
    doneRow(frame)?.querySelector<HTMLElement>('button[aria-label="Dismiss agent"]')?.click()
    await settle()
  }
})

export const afterClearFinished = defineFixture({
  ...base,
  interact: async (frame) => {
    await openRowMenu(frame)
    // Wait out the menu's opening-click suppression window.
    await new Promise((resolve) => setTimeout(resolve, 600))
    menuItem(frame, 'Clear Finished Agents')?.click()
    await settle()
  }
})
