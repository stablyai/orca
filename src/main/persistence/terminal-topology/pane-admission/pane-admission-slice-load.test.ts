// A sliced pane admission must write exactly what the whole-partition load wrote, or the stored layout drifts.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import type {
  CommandOf,
  LayoutCommand
} from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type * as Crypto from 'node:crypto'
import type * as SliceLoad from './pane-admission-slice-load'
import {
  admitPaneToSession,
  applyCommandToSession,
  withdrawPaneFromSession,
  type TerminalPaneAdmission
} from './terminal-pane-admission'
import {
  editorOpen,
  fleet,
  key,
  leaf,
  sleptRecord,
  withPair,
  withSleptPane
} from './pane-admission-slice.test-fixture'

beforeEach(() => {
  vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1')
})
afterEach(() => {
  vi.unstubAllEnvs()
})

const mode = vi.hoisted(
  (): {
    slice: boolean
    sliced: number
    minted: number
  } => ({ slice: true, sliced: 0, minted: 0 })
)

// Both runs must mint the same ids for a new group to compare.
vi.mock('node:crypto', async (importOriginal) => ({
  ...(await importOriginal<typeof Crypto>()),
  randomUUID: () => `00000000-0000-4000-8000-${String(++mode.minted).padStart(12, '0')}`
}))

vi.mock('./pane-admission-slice-load', async (importOriginal) => {
  const actual = await importOriginal<typeof SliceLoad>()
  return {
    ...actual,
    loadPaneCommandLayout: (...args: Parameters<typeof actual.loadPaneCommandLayout>) => {
      if (!mode.slice) {
        const [hostId, session] = args
        const loaded = loadWorkspaceLayoutWithoutReport(hostId, session, nameBasedLoadContext())
        return { loaded }
      }
      const load = actual.loadPaneCommandLayout(...args)
      mode.sliced += load.slice ? 1 : 0
      return load
    },
    loadPaneCommandSlice: (...args: Parameters<typeof actual.loadPaneCommandSlice>) => {
      if (!mode.slice) {
        return null
      }
      const load = actual.loadPaneCommandSlice(...args)
      mode.sliced += load ? 1 : 0
      return load
    }
  }
})

type Run = () =>
  | ReturnType<typeof admitPaneToSession>
  | ReturnType<typeof withdrawPaneFromSession>
  | ReturnType<typeof applyCommandToSession>

type CommandRun = () => ReturnType<typeof applyCommandToSession>

const apply =
  (
    session: WorkspaceSessionState,
    command: LayoutCommand,
    live?: Parameters<typeof applyCommandToSession>[4]
  ): CommandRun =>
  () =>
    applyCommandToSession(LOCAL_EXECUTION_HOST_ID, session, command, {}, live)

const admit =
  (session: WorkspaceSessionState, admission: TerminalPaneAdmission): Run =>
  () =>
    admitPaneToSession(LOCAL_EXECUTION_HOST_ID, session, admission)

const create = (
  workspace: string,
  tabId: string,
  extra: Pick<CommandOf<'createTerminalTab'>, 'groupId' | 'split'> = {}
): TerminalPaneAdmission => ({
  type: 'createTerminalTab',
  workspace,
  tabId,
  leafId: leaf(500),
  ...extra
})

const CASES: [string, (session: WorkspaceSessionState) => Run][] = [
  ['a new tab in a plain workspace', (s) => admit(s, create(key(3), 'new-tab'))],
  ['a new tab in a workspace sharing a pane id', (s) => admit(s, create(key(21), 'new-tab'))],
  ['a new tab in a workspace sharing a row', (s) => admit(s, create(key(23), 'new-tab'))],
  ['the first tab of a new workspace', (s) => admit(s, create(key(40), 'new-tab'))],
  ['a tab id another workspace holds', (s) => admit(s, create(key(3), 't7'))],
  ['a tab id closed in another workspace', (s) => admit(s, create(key(3), 'closed-tab'))],
  [
    'a split into a group id another workspace holds',
    (s) =>
      admit(
        s,
        create(key(3), 'new-tab', {
          groupId: 'group-t8',
          split: { besideGroupId: 'group-t3', direction: 'right' }
        })
      )
  ],
  [
    'a split pane',
    (s) =>
      admit(s, {
        type: 'splitPane',
        workspace: key(22),
        tabId: 't22',
        leafId: leaf(22),
        direction: 'vertical',
        newLeafId: leaf(501)
      })
  ],
  [
    'the withdrawn last pane of a row another workspace also lists',
    (s) => () =>
      withdrawPaneFromSession(LOCAL_EXECUTION_HOST_ID, s, {
        type: 'closePane',
        workspace: key(24),
        tabId: 't24',
        leafId: leaf(24)
      })
  ],
  [
    'the withdrawn last pane of a row stored twice',
    (s) => () =>
      withdrawPaneFromSession(LOCAL_EXECUTION_HOST_ID, s, {
        type: 'closePane',
        workspace: key(26),
        tabId: 't26',
        leafId: leaf(26)
      })
  ],
  [
    'a new tab beside a folded row the selections name',
    (s) => admit(s, create(key(27), 'new-tab'))
  ],
  [
    'a withdrawn pane',
    (s) => () =>
      withdrawPaneFromSession(LOCAL_EXECUTION_HOST_ID, s, {
        type: 'closePane',
        workspace: key(22),
        tabId: 't22',
        leafId: leaf(122)
      })
  ]
]

/** Commands main applies on a sliced load (main-owned layouts only). */
const COMMAND_CASES: [
  string,
  (session: WorkspaceSessionState) => CommandRun,
  ((result: ReturnType<typeof applyCommandToSession>) => void)?
][] = [
  [
    'a pane grid',
    (s) =>
      apply(s, {
        type: 'setPaneGrid',
        workspace: key(3),
        tabId: 't3',
        leafId: leaf(3),
        grid: { cols: 120, rows: 40 }
      })
  ],
  [
    'a pane grid in a workspace sharing a pane id',
    (s) =>
      apply(s, {
        type: 'setPaneGrid',
        workspace: key(21),
        tabId: 't21',
        leafId: leaf(99),
        grid: { cols: 80, rows: 24 }
      })
  ],
  [
    'a pane grid on a row another workspace also lists',
    (s) =>
      apply(s, {
        type: 'setPaneGrid',
        workspace: key(22),
        tabId: 't22',
        leafId: leaf(122),
        grid: { cols: 100, rows: 30 }
      })
  ],
  [
    'a new editor tab',
    (s) => apply(s, editorOpen(key(50), '/fleet/w50/new.ts', { tabId: 'e-new' }))
  ],
  [
    'an editor open of a file the group already shows',
    (s) => apply(s, editorOpen(key(50), '/fleet/w50/app.ts', { tabId: 'e-again' }))
  ],
  [
    'a preview open replacing the group’s preview',
    (s) => apply(s, editorOpen(key(51), '/fleet/w51/next.ts', { tabId: 'e-next', preview: true }))
  ],
  [
    'a pinning open of the previewed file',
    (s) => apply(s, editorOpen(key(51), '/fleet/w51/peek.ts'))
  ],
  [
    'an editor open whose drawn id another workspace holds',
    (s) => apply(s, editorOpen(key(50), '/fleet/w50/other.ts', { tabId: 't3' }))
  ],
  [
    'an editor open into a new group',
    (s) =>
      apply(
        s,
        editorOpen(key(50), '/fleet/w50/side.ts', {
          tabId: 'e-side',
          groupId: 'group-side',
          split: { besideGroupId: 'group-t50', direction: 'right' }
        })
      )
  ],
  [
    'an editor open into a new group whose id another workspace holds',
    (s) =>
      apply(
        s,
        editorOpen(key(50), '/fleet/w50/side.ts', {
          tabId: 'e-side',
          groupId: 'group-t3',
          split: { besideGroupId: 'group-t50', direction: 'right' }
        })
      )
  ],
  [
    'an editor open in a workspace with no tabs yet',
    (s) => apply(s, editorOpen(key(40), '/fleet/w40/first.ts', { tabId: 'e-first' }))
  ],
  [
    'a promoted preview',
    (s) => apply(s, { type: 'promotePreviewTab', workspace: key(51), tabId: 'e51' })
  ],
  [
    'a new chat tab',
    (s) =>
      apply(s, {
        type: 'openAgentSessionTab',
        workspace: key(3),
        sessionId: 'chat-new',
        agent: 'codex',
        tabId: 'agent-session:chat-new',
        afterTabId: 't3'
      })
  ],
  [
    'a chat tab in a workspace with no tabs yet',
    (s) =>
      apply(s, {
        type: 'openAgentSessionTab',
        workspace: key(40),
        sessionId: 'chat-first',
        agent: 'claude',
        tabId: 'agent-session:chat-first'
      })
  ],
  [
    'a chat tab whose drawn id another workspace holds',
    (s) =>
      apply(s, {
        type: 'openAgentSessionTab',
        workspace: key(50),
        sessionId: 'chat-taken',
        agent: 'codex',
        tabId: 't3'
      })
  ],
  [
    'a chat tab opened into a new split group',
    (s) =>
      apply(s, {
        type: 'openAgentSessionTab',
        workspace: key(50),
        sessionId: 'chat-split',
        agent: 'claude',
        tabId: 'agent-session:chat-split',
        groupId: 'group-chat-split',
        split: { besideGroupId: 'group-t50', direction: 'right' }
      })
  ],
  [
    'a tab rename',
    (s) =>
      apply(s, { type: 'renameTab', workspace: key(3), tabId: 't3', kind: 'custom', title: 'x' })
  ],
  [
    'a rename of a row another workspace also lists',
    (s) =>
      apply(s, { type: 'renameTab', workspace: key(22), tabId: 't22', kind: 'custom', title: 'x' })
  ],
  [
    'a pane rename',
    (s) =>
      apply(s, {
        type: 'renamePane',
        workspace: key(22),
        tabId: 't22',
        leafId: leaf(22),
        title: 'p'
      })
  ],
  [
    'a bound pane start',
    (s) =>
      apply(
        s,
        { type: 'startPane', workspace: key(27), paneKey: `tC:${leaf(271)}` },
        { retiresBinding: () => true }
      ),
    (r) => {
      expect(r.session).not.toBeNull()
      expect(r.effects).toMatchObject({
        stopPtyIds: ['pty-27'],
        startPaneKeys: [`tC:${leaf(271)}`]
      })
    }
  ],
  [
    'a bound pane restart',
    (s) => apply(s, { type: 'restartPane', workspace: key(27), paneKey: `tC:${leaf(271)}` }),
    (r) => {
      expect(r.session).not.toBeNull()
      expect(r.effects).toMatchObject({
        stopPtyIds: ['pty-27'],
        startPaneKeys: [`tC:${leaf(271)}`]
      })
    }
  ],
  [
    'a pane sleep (recordOnly)',
    (s) =>
      apply(s, {
        type: 'sleep',
        workspace: key(3),
        paneKeys: [`t3:${leaf(3)}`],
        records: [sleptRecord(key(3), 't3', leaf(3))],
        recordOnly: true
      }),
    (r) => expect(r.session).not.toBeNull()
  ],
  [
    'a whole-workspace sleep',
    (s) =>
      apply(s, {
        type: 'sleep',
        workspace: key(27),
        records: [sleptRecord(key(27), 'tC', leaf(271))]
      }),
    (r) => {
      expect(r.session).not.toBeNull()
      expect(r.effects?.stopPtyIds).toEqual(['pty-27'])
    }
  ],
  [
    'a pane wake (recordOnly)',
    (s) =>
      apply(withSleptPane(s, key(3), 't3', leaf(3)), {
        type: 'wake',
        workspace: key(3),
        paneKeys: [`t3:${leaf(3)}`],
        recordOnly: true
      }),
    (r) => expect(r.session).not.toBeNull()
  ],
  [
    'a pane wake (non-recordOnly)',
    (s) =>
      apply(withSleptPane(s, key(3), 't3', leaf(3)), {
        type: 'wake',
        workspace: key(3),
        paneKeys: [`t3:${leaf(3)}`]
      }),
    (r) => expect(r.effects?.startPaneKeys).toEqual([`t3:${leaf(3)}`])
  ],
  [
    'a whole-workspace wake',
    (s) => apply(withSleptPane(s, key(3), 't3', leaf(3)), { type: 'wake', workspace: key(3) }),
    (r) => expect(r.effects?.startPaneKeys).toEqual([`t3:${leaf(3)}`])
  ],
  [
    'a bound pane terminal release',
    (s) =>
      apply(s, {
        type: 'releasePaneTerminal',
        workspace: key(27),
        tabId: 'tC',
        leafId: leaf(271),
        ptyId: 'pty-27'
      }),
    (r) => expect(r.session).not.toBeNull()
  ],
  [
    'tab props',
    (s) => apply(s, { type: 'setTabProps', workspace: key(4), tabId: 't4', color: 'red' })
  ],
  [
    'a split',
    (s) =>
      apply(s, {
        type: 'splitPane',
        workspace: key(3),
        tabId: 't3',
        leafId: leaf(3),
        direction: 'vertical'
      })
  ],
  [
    'a split in a workspace sharing a pane id',
    (s) =>
      apply(s, {
        type: 'splitPane',
        workspace: key(21),
        tabId: 't21',
        leafId: leaf(99),
        direction: 'horizontal'
      })
  ],
  [
    'a pane close',
    (s) => apply(s, { type: 'closePane', workspace: key(22), tabId: 't22', leafId: leaf(122) })
  ],
  ['a tab close', (s) => apply(s, { type: 'closeTabs', workspace: key(5), tabIds: ['t5'] })],
  [
    'a recorded tab close',
    (s) => apply(s, { type: 'closeTabs', workspace: key(6), tabIds: ['t6'], recordClose: 'user' })
  ],
  [
    'a close of a row another workspace also lists',
    (s) => apply(s, { type: 'closeTabs', workspace: key(24), tabIds: ['t24'] })
  ],
  [
    'a tab move',
    (s) =>
      apply(withPair(s), {
        type: 'moveTab',
        workspace: key(30),
        tabId: 'p2',
        toGroupId: 'pair',
        index: 0
      })
  ],
  [
    'a group split',
    (s) =>
      apply(withPair(s), {
        type: 'splitGroup',
        workspace: key(30),
        tabId: 'p2',
        besideGroupId: 'pair',
        direction: 'right'
      })
  ],
  ['equalized panes', (s) => apply(s, { type: 'equalizePanes', workspace: key(22), tabId: 't22' })],
  [
    'a created tab',
    (s) =>
      apply(s, { type: 'createTerminalTab', workspace: key(8), tabId: 'made', leafId: leaf(600) })
  ],
  [
    'a created tab with an id another workspace holds',
    (s) =>
      apply(s, { type: 'createTerminalTab', workspace: key(8), tabId: 't9', leafId: leaf(601) })
  ],
  [
    'a created tab with a closed id',
    (s) =>
      apply(s, {
        type: 'createTerminalTab',
        workspace: key(8),
        tabId: 'closed-tab',
        leafId: leaf(602)
      })
  ],
  [
    'a created tab with minted ids',
    (s) => apply(s, { type: 'createTerminalTab', workspace: key(40) })
  ]
]

describe('main-owned layouts', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ['Date'] })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each(CASES)('slices %s with the whole load’s result', (_case, runOf) => {
    const session = fleet()
    mode.slice = false
    mode.minted = 0
    const whole = runOf(session)()
    mode.slice = true
    mode.minted = 0
    mode.sliced = 0
    const sliced = runOf(session)()

    expect(mode.sliced).toBe(1)
    expect(sliced.value).toEqual(whole.value)
    expect(sliced.workspaces).toEqual(whole.workspaces)
    expect(sliced.session === null).toBe(whole.session === null)
    expect(sliced.session).toEqual(whole.session)
  })
})

describe('main-owned layout commands', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ['Date'] })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each(COMMAND_CASES)('slices %s with the whole load’s result', (_case, runOf, assert) => {
    const session = fleet()
    mode.slice = false
    mode.minted = 0
    const whole = runOf(session)()
    mode.slice = true
    mode.minted = 0
    mode.sliced = 0
    const sliced = runOf(session)()

    expect(mode.sliced).toBe(1)
    expect(sliced.value).toEqual(whole.value)
    expect(sliced.workspaces).toEqual(whole.workspaces)
    expect(sliced.session).toEqual(whole.session)
    expect(sliced.effects).toEqual(whole.effects)
    expect(sliced.views).toEqual(whole.views)
    assert?.(sliced)
  })
})
