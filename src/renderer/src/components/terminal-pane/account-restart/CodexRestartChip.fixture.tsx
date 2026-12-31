import { defineFixture } from '../../../component-fixtures/component-fixture'
import CodexRestartChip from './CodexRestartChip'

const LEAF_1 = '11111111-1111-4111-8111-111111111111'
const LEAF_2 = '22222222-2222-4222-8222-222222222222'
const LEAF_3 = '33333333-3333-4333-8333-333333333333'
const LEAF_4 = '44444444-4444-4444-8444-444444444444'
const LEAF_5 = '55555555-5555-4555-8555-555555555555'

function makeHostNotice(overrides?: { restartRequested?: true }) {
  return {
    previousAccountLabel: 'Personal',
    nextAccountLabel: 'Work',
    previousAccountId: 'acct-personal',
    nextAccountId: 'acct-work',
    laneKey: 'host',
    ...overrides
  }
}

function PaneStage({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="relative h-64 w-full overflow-hidden rounded-lg border border-border bg-background">
      <div className="p-3 font-mono text-xs leading-5 text-muted-foreground opacity-65">
        <div>~/projects/atlas $ codex</div>
        <div>Codex · Personal</div>
        <div>All checks passed.</div>
      </div>
      {children}
    </div>
  )
}

const singleStore = {
  tabsByWorktree: {
    'wt-alpha': [{ id: 'tab-1', worktreeId: 'wt-alpha', title: 'Codex' }]
  },
  ptyIdsByTabId: { 'tab-1': ['pty-1'] },
  terminalLayoutsByTabId: {
    'tab-1': { root: { type: 'leaf', id: LEAF_1 }, ptyIdsByLeafId: { [LEAF_1]: 'pty-1' } }
  },
  codexRestartNoticeByPtyId: {
    'pty-1': makeHostNotice()
  }
}

const multiStore = {
  tabsByWorktree: {
    'wt-alpha': [
      { id: 'tab-1', worktreeId: 'wt-alpha', title: 'Codex 1' },
      { id: 'tab-2', worktreeId: 'wt-alpha', title: 'Codex 2' },
      { id: 'tab-3', worktreeId: 'wt-alpha', title: 'Codex 3' }
    ],
    'wt-beta': [
      { id: 'tab-4', worktreeId: 'wt-beta', title: 'Codex 4' },
      { id: 'tab-5', worktreeId: 'wt-beta', title: 'Codex 5' }
    ]
  },
  ptyIdsByTabId: {
    'tab-1': ['pty-1'],
    'tab-2': ['pty-2'],
    'tab-3': ['pty-3'],
    'tab-4': ['pty-4'],
    'tab-5': ['pty-5']
  },
  terminalLayoutsByTabId: {
    'tab-1': { root: { type: 'leaf', id: LEAF_1 }, ptyIdsByLeafId: { [LEAF_1]: 'pty-1' } },
    'tab-2': { root: { type: 'leaf', id: LEAF_2 }, ptyIdsByLeafId: { [LEAF_2]: 'pty-2' } },
    'tab-3': { root: { type: 'leaf', id: LEAF_3 }, ptyIdsByLeafId: { [LEAF_3]: 'pty-3' } },
    'tab-4': { root: { type: 'leaf', id: LEAF_4 }, ptyIdsByLeafId: { [LEAF_4]: 'pty-4' } },
    'tab-5': { root: { type: 'leaf', id: LEAF_5 }, ptyIdsByLeafId: { [LEAF_5]: 'pty-5' } }
  },
  codexRestartNoticeByPtyId: {
    'pty-1': makeHostNotice(),
    'pty-2': makeHostNotice(),
    'pty-3': makeHostNotice(),
    'pty-4': makeHostNotice(),
    'pty-5': makeHostNotice()
  }
}

export const singleSession = defineFixture({
  width: 480,
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture seeds only the slice fields CodexRestartChip reads.
  store: singleStore as never,
  render: () => (
    <PaneStage>
      <CodexRestartChip ptyId="pty-1" onReturnFocus={() => {}} />
    </PaneStage>
  )
})

export const multiSession = defineFixture({
  width: 480,
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture seeds only the slice fields CodexRestartChip reads.
  store: multiStore as never,
  render: () => (
    <PaneStage>
      <CodexRestartChip ptyId="pty-1" onReturnFocus={() => {}} />
    </PaneStage>
  )
})

export const multiSessionNarrow360 = defineFixture({
  width: 360,
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture seeds only the slice fields CodexRestartChip reads.
  store: multiStore as never,
  render: () => (
    <PaneStage>
      <CodexRestartChip ptyId="pty-1" onReturnFocus={() => {}} />
    </PaneStage>
  )
})

export const confirmMultiWorkspace = defineFixture({
  width: 480,
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture seeds only the slice fields CodexRestartChip reads.
  store: multiStore as never,
  interact: async (frame) => {
    const button = Array.from(frame.querySelectorAll('button')).find((node) =>
      node.textContent?.includes('Restart all (5)')
    )
    button?.click()
  },
  render: () => (
    <PaneStage>
      <CodexRestartChip ptyId="pty-1" onReturnFocus={() => {}} />
    </PaneStage>
  )
})

const restartingPendingStore = {
  ...singleStore,
  codexRestartNoticeByPtyId: {
    'pty-1': makeHostNotice({ restartRequested: true })
  },
  pendingPaneAccountRestarts: { 'pty-1': 'codex' }
}

const restartingClaimedStore = {
  ...singleStore,
  codexRestartNoticeByPtyId: {
    'pty-1': makeHostNotice({ restartRequested: true })
  },
  pendingPaneAccountRestarts: {}
}

export const restartingPending = defineFixture({
  width: 480,
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture seeds only the slice fields CodexRestartChip reads.
  store: restartingPendingStore as never,
  render: () => (
    <PaneStage>
      <CodexRestartChip ptyId="pty-1" onReturnFocus={() => {}} />
    </PaneStage>
  )
})

export const restartingClaimed = defineFixture({
  width: 480,
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture seeds only the slice fields CodexRestartChip reads.
  store: restartingClaimedStore as never,
  render: () => (
    <PaneStage>
      <CodexRestartChip ptyId="pty-1" onReturnFocus={() => {}} />
    </PaneStage>
  )
})

const OLD_HOST_PTY = 'remote:old-host@@term-1'

// A paired host from before terminals could be restarted through its layout.
const unavailableStore = {
  tabsByWorktree: {
    'wt-alpha': [{ id: 'web-terminal-tab-1', worktreeId: 'wt-alpha', title: 'Codex' }]
  },
  ptyIdsByTabId: { 'web-terminal-tab-1': [OLD_HOST_PTY] },
  codexRestartNoticeByPtyId: { [OLD_HOST_PTY]: makeHostNotice() },
  runtimeStatusByEnvironmentId: new Map([['old-host', { status: { capabilities: [] } }]])
}

export const restartUnavailable = defineFixture({
  width: 480,
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture seeds only the slice fields CodexRestartChip reads.
  store: unavailableStore as never,
  render: () => (
    <PaneStage>
      <CodexRestartChip ptyId={OLD_HOST_PTY} onReturnFocus={() => {}} />
    </PaneStage>
  )
})

export const restartUnavailableNarrow = defineFixture({
  width: 260,
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture seeds only the slice fields CodexRestartChip reads.
  store: unavailableStore as never,
  render: () => (
    <PaneStage>
      <CodexRestartChip ptyId={OLD_HOST_PTY} onReturnFocus={() => {}} />
    </PaneStage>
  )
})
