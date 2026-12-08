// A sliced pane admission must write exactly what the whole-partition load wrote, or the stored layout drifts.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  loadWorkspaceLayoutWithoutReport,
  workspaceKeys
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import type {
  CommandOf,
  LayoutCommand
} from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type * as Crypto from 'node:crypto'
import type * as SliceLoad from './pane-admission-slice-load'
import { SLICE_FIELD_SCOPES } from './pane-admission-slice-records'
import { reboundLeafIds } from '../pane-ownership/layout-command-binding-generations'
import { applyPtyBinding } from '../../loading-store/terminal-bindings/pty-binding-session-update'
import { removeWorkspaceSessionOwner } from '../../restoring-sessions/session-owner-removal'
import {
  buildFreshSessionRefsForSession,
  cachedSessionRefsForSession
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-ties'
import { hasPendingSessionPatchDeltaFor } from '../../../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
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

const mode = vi.hoisted(
  (): {
    main: boolean
    slice: boolean
    sliced: number
    minted: number
    lastSlice?: WorkspaceSessionState
  } => ({ main: true, slice: true, sliced: 0, minted: 0 })
)

// Both runs must mint the same ids for a new group to compare.
vi.mock('node:crypto', async (importOriginal) => ({
  ...(await importOriginal<typeof Crypto>()),
  randomUUID: () => `00000000-0000-4000-8000-${String(++mode.minted).padStart(12, '0')}`
}))

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  get ORCA_LAYOUT_OWNER_IS_MAIN() {
    return mode.main
  }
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
      mode.lastSlice = load.slice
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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Each record the sliced write changed, as `result` holds it. */
function rewritten(
  stored: WorkspaceSessionState,
  sliced: WorkspaceSessionState,
  result: WorkspaceSessionState
): Record<string, unknown> {
  const records: Record<string, unknown> = {}
  const [storedFields, slicedFields, resultFields]: Record<string, unknown>[] = [
    stored,
    sliced,
    result
  ]
  for (const field of new Set([...Object.keys(stored), ...Object.keys(sliced)])) {
    const [was, is] = [storedFields[field], slicedFields[field]]
    const keyed = (value: unknown): Record<string, unknown> | null =>
      isRecord(value) ? value : null
    const [wasMap, isMap, resultMap] = [keyed(was), keyed(is), keyed(resultFields[field])]
    if (!wasMap || !isMap) {
      if (JSON.stringify(was) !== JSON.stringify(is)) {
        records[field] = resultFields[field]
      }
      continue
    }
    for (const key of new Set([...Object.keys(wasMap), ...Object.keys(isMap)])) {
      if (JSON.stringify(wasMap[key]) !== JSON.stringify(isMap[key])) {
        records[`${field}.${key}`] = resultMap?.[key]
      }
    }
  }
  return records
}

/** Whether a `field.key` record is one the slice loaded: its own workspaces' entries and its rows' and panes' records. */
function loadedBy(slice: WorkspaceSessionState): (record: string) => boolean {
  const workspaces = new Set(workspaceKeys(slice))
  const fields: Record<string, unknown> = slice
  return (record) => {
    const dot = record.indexOf('.')
    if (dot === -1) {
      return false
    }
    const [field, key] = [record.slice(0, dot), record.slice(dot + 1)]
    const map = fields[field]
    const scope: unknown = Object.hasOwn(SLICE_FIELD_SCOPES, field)
      ? Object.entries(SLICE_FIELD_SCOPES).find(([name]) => name === field)?.[1]
      : undefined
    if (scope === 'workspace' || scope === 'workspace-selection') {
      return workspaces.has(key)
    }
    return isRecord(map) && Object.hasOwn(map, key)
  }
}

function pick(records: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(keys.map((key) => [key, records[key]]))
}

function loadedLayout(session: WorkspaceSessionState) {
  return loadWorkspaceLayoutWithoutReport(LOCAL_EXECUTION_HOST_ID, session, nameBasedLoadContext())
    .layout
}

describe.each([
  ['main-owned', true],
  ['window-owned', false]
])('%s layouts', (_name, main) => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ['Date'] })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each(CASES)('slices %s with the whole load’s result', (_case, runOf) => {
    mode.main = main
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
    if (main) {
      expect(sliced.session).toEqual(whole.session)
    } else if (whole.session && sliced.session) {
      // Window-owned whole loads rewrite every record; the slice rewrites its own exactly as they did.
      expect(loadedLayout(sliced.session)).toEqual(loadedLayout(whole.session))
      expect(rewritten(session, sliced.session, whole.session)).toEqual(
        rewritten(session, sliced.session, sliced.session)
      )
      // And every record the whole rewrite changed among those the slice loaded, so none is left stale.
      const inSlice = loadedBy(mode.lastSlice!)
      const fixed = Object.keys(rewritten(session, whole.session, whole.session)).filter(inSlice)
      expect(pick(rewritten(session, whole.session, sliced.session), fixed)).toEqual(
        pick(rewritten(session, whole.session, whole.session), fixed)
      )
    }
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
    mode.main = true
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

it('keeps the redirect to the tab-bar terminal when a sliced window-owned write drops a folded row', () => {
  mode.main = false
  vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ['Date'] })
  const session = fleet()
  mode.slice = false
  mode.minted = 0
  const whole = admit(session, create(key(27), 'new-tab'))()
  mode.slice = true
  mode.minted = 0
  const sliced = admit(session, create(key(27), 'new-tab'))()
  vi.useRealTimers()

  expect(whole.session?.activeTabIdByWorktree?.[key(27)]).not.toBe('tD')
  expect(sliced.session?.activeTabIdByWorktree?.[key(27)]).toBe(
    whole.session?.activeTabIdByWorktree?.[key(27)]
  )
  expect(sliced.session?.activeTabId).toBe(whole.session?.activeTabId)
  expect(whole.session?.activeTabIdByWorktree?.['legacy-key']).not.toBe('tD')
  expect(sliced.session?.activeTabIdByWorktree?.['legacy-key']).toBe(
    whole.session?.activeTabIdByWorktree?.['legacy-key']
  )
})

it('keeps records the slice never loaded when a sliced window-owned write rewrites its own', () => {
  mode.main = false
  vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ['Date'] })
  const session = fleet()
  mode.slice = false
  mode.minted = 0
  const whole = admit(session, create(key(3), 'new-tab'))()
  mode.slice = true
  mode.minted = 0
  mode.sliced = 0
  const sliced = admit(session, create(key(3), 'new-tab'))()
  vi.useRealTimers()

  expect(mode.sliced).toBe(1)
  expect(whole.session?.terminalPtyIncarnationsByPaneKey?.['t3:0']).toBe('legacy-incarnation')
  expect(sliced.session?.terminalPtyIncarnationsByPaneKey?.['t3:0']).toBe('legacy-incarnation')
  expect(whole.session?.terminalLayoutsByTabId.orphan).toBeDefined()
  expect(sliced.session?.terminalLayoutsByTabId.orphan).toEqual(
    whole.session?.terminalLayoutsByTabId.orphan
  )
})

describe('session-refs lineage and reboundLeafIds invariants', () => {
  it('updates cached session refs on a single applyPtyBinding step and matches a fresh uncached build', () => {
    mode.main = true
    mode.slice = true
    const before = fleet()
    expect(cachedSessionRefsForSession(before, LOCAL_EXECUTION_HOST_ID)).not.toBeNull()

    const after = applyPtyBinding(
      {
        worktreeId: key(4),
        tabId: 't4',
        leafId: leaf(4),
        ptyId: 'pty-single-bind-4',
        incarnationId: 'inc-single-4'
      },
      before,
      key(4),
      `t4:${leaf(4)}`
    ).session
    expect(hasPendingSessionPatchDeltaFor(after)).toBe(true)

    const cached = cachedSessionRefsForSession(after, LOCAL_EXECUTION_HOST_ID)
    const fresh = buildFreshSessionRefsForSession(after)
    expect(cached).not.toBeNull()
    expect(fresh).not.toBeNull()
    expect([...(cached!.refs.get(key(4)) ?? [])].sort()).toEqual(
      [...(fresh!.get(key(4)) ?? [])].sort()
    )
    expect(cached!.refs.get(key(4))?.has('pty:pty-single-bind-4')).toBe(true)
  })

  it('keeps cached session refs identical to a fresh build across chained commands, PTY binds, and workspace removal', () => {
    mode.main = true
    mode.slice = true
    let session = fleet()
    const checkParity = (label: string): void => {
      const cached = cachedSessionRefsForSession(session, LOCAL_EXECUTION_HOST_ID)
      const fresh = buildFreshSessionRefsForSession(session)
      expect(cached, `${label}: cached`).not.toBeNull()
      expect(fresh, `${label}: fresh`).not.toBeNull()
      expect([...cached!.refs.keys()].sort()).toEqual([...fresh!.keys()].sort())
      for (const ws of fresh!.keys()) {
        expect([...(cached!.refs.get(ws) ?? [])].sort(), `${label}[${ws}]`).toEqual(
          [...(fresh!.get(ws) ?? [])].sort()
        )
      }
    }

    checkParity('initial')
    const split = admitPaneToSession(LOCAL_EXECUTION_HOST_ID, session, {
      type: 'splitPane',
      workspace: key(3),
      tabId: 't3',
      leafId: leaf(3),
      newLeafId: leaf(701),
      direction: 'vertical'
    })
    session = split.session!
    const bound = applyPtyBinding(
      {
        worktreeId: key(3),
        tabId: 't3',
        leafId: leaf(701),
        ptyId: 'pty-chain-701',
        incarnationId: 'inc-701'
      },
      session,
      key(3),
      `t3:${leaf(701)}`
    )
    session = bound.session
    const created = admitPaneToSession(LOCAL_EXECUTION_HOST_ID, session, {
      type: 'createTerminalTab',
      workspace: key(40),
      tabId: 't40-new',
      leafId: leaf(702)
    })
    session = created.session!
    session = removeWorkspaceSessionOwner(session, key(5))!
    // Consumes the full chained lineage without calling cachedSessionRefs between intermediate steps.
    checkParity('after-chain')
  })

  it('reboundLeafIds detects changed and new bindings without scanning unchanged tabs', () => {
    mode.main = true
    const before = fleet()
    expect(reboundLeafIds(before, before)).toEqual([])

    const bound = applyPtyBinding(
      {
        worktreeId: key(3),
        tabId: 't3',
        leafId: leaf(3),
        ptyId: 'pty-rebound-1',
        incarnationId: 'inc-r1'
      },
      before,
      key(3),
      `t3:${leaf(3)}`
    ).session
    expect(reboundLeafIds(before, bound)).toEqual([leaf(3)])

    const reboundAgain = applyPtyBinding(
      {
        worktreeId: key(3),
        tabId: 't3',
        leafId: leaf(3),
        ptyId: 'pty-rebound-2',
        incarnationId: 'inc-r2'
      },
      bound,
      key(3),
      `t3:${leaf(3)}`
    ).session
    expect(reboundLeafIds(bound, reboundAgain)).toEqual([leaf(3)])

    // Rename does not touch terminalLayoutsByTabId.
    const renamed = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, reboundAgain, {
      type: 'renameTab',
      workspace: key(3),
      tabId: 't3',
      kind: 'custom',
      title: 'no-rebind'
    }).session!
    expect(reboundLeafIds(reboundAgain, renamed)).toEqual([])
  })
})
