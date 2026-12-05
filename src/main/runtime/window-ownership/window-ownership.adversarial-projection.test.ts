// REVIEW-55819 adversarial tests: one-window fence identity and the D7 sequence.
import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import { windowViewRecordOf } from '../../../shared/workspace-layout/persistence/window-view-record'
import type { WorkspaceLayoutStreamEvent } from '../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import {
  addTerminal,
  fleet,
  key,
  leaf
} from '../../persistence/terminal-topology/pane-admission/pane-admission-slice.test-fixture'
import { isLayoutField, windowViewPatchForMain } from '../../persistence/window-save-view'
import { WorkspaceLayoutStream } from '../terminal/surface/workspace-layout-stream'
import { fenceWindowViewRecord } from './window-view-save-fence'

const HOST: ExecutionHostId = LOCAL_EXECUTION_HOST_ID

function withoutLayout(session: WorkspaceSessionState): WorkspaceSessionState {
  const fields: Record<string, unknown> = { ...session }
  for (const field of Object.keys(fields)) {
    if (isLayoutField(field)) {
      delete fields[field]
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a session copy minus its layout fields.
  return fields as WorkspaceSessionState
}

type Edit = (window: WorkspaceSessionState, stored: WorkspaceSessionState) => string[]

// The same edits window-save-view.test.ts proves main stores today.
const CASES: [string, Edit][] = [
  [
    'a renamed row, a focused pane and a group selection',
    (w) => {
      w.tabsByWorktree[key(3)]![0]!.title = 'renamed'
      w.terminalLayoutsByTabId.t3!.activeLeafId = leaf(3)
      w.tabGroups![key(3)]![0]!.activeTabId = 'orphan'
      return [key(3)]
    }
  ],
  [
    'scrollback saved at shutdown',
    (w) => {
      w.terminalLayoutsByTabId.t4!.buffersByLeafId = { [leaf(4)]: 'echo hi\r\nhi\r\n' }
      return [key(4)]
    }
  ],
  [
    'a tab only the window drew',
    (w) => {
      addTerminal(w, key(5), 'window-only', [leaf(700)], { groupId: 'group-t5' })
      return [key(5)]
    }
  ],
  [
    'a split row another workspace also lists',
    (w) => {
      w.tabsByWorktree[key(22)]![0]!.title = 'shared'
      w.terminalLayoutsByTabId.t22!.activeLeafId = leaf(122)
      return [key(22)]
    }
  ],
  [
    'a workspace sharing a pane id',
    (w) => {
      w.tabsByWorktree[key(21)]![0]!.title = 'reminted'
      w.terminalLayoutsByTabId.t21!.buffersByLeafId = { [leaf(99)]: 'scrollback' }
      return [key(21)]
    }
  ]
]

describe('REVIEW-55819 adversarial: one window, the fence changes nothing', () => {
  const everythingIsMains = (): string => MAIN_WINDOW_KEY

  it.each(CASES)('a patch for %s stores the same with and without the fence', (_case, edit) => {
    const stored = fleet()
    const window = structuredClone(stored)
    const workspaces = edit(window, stored)
    const record = windowViewRecordOf(HOST, window, workspaces)
    const fenced = fenceWindowViewRecord(stored, record, HOST, MAIN_WINDOW_KEY, everythingIsMains)
    expect(fenced).toEqual(record)
    const before = windowViewPatchForMain(stored, withoutLayout(window), HOST, record)
    const after = windowViewPatchForMain(stored, withoutLayout(window), HOST, fenced)
    expect(after.patch).toEqual(before.patch)
    expect(after.unkept).toEqual(before.unkept)
  })

  it.each(CASES)('a full save for %s keeps every map entry', (_case, edit) => {
    const stored = fleet()
    const window = structuredClone(stored)
    edit(window, stored)
    const record = windowViewRecordOf(HOST, window, null)
    expect(fenceWindowViewRecord(stored, record, HOST, MAIN_WINDOW_KEY, everythingIsMains)).toEqual(
      record
    )
  })
})

describe('REVIEW-55819 adversarial: per-window gapless sequence (D7)', () => {
  const WS_1 = 'repo-a::/work/a1'
  const WS_2 = 'repo-a::/work/a2'
  const ID_2 = workspaceIdentityOf(HOST, WS_2)

  function streamHarness() {
    const owners = new Map<WorkspaceIdentity, string>()
    const tab = (id: string, ptyId: string, worktreeId: string) => ({
      id,
      ptyId,
      worktreeId,
      title: id,
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    })
    const session: WorkspaceSessionState = {
      activeRepoId: 'repo-a',
      activeWorktreeId: WS_1,
      activeTabId: 'tab-1',
      terminalLayoutsByTabId: {},
      tabsByWorktree: {
        [WS_1]: [tab('tab-1', 'pty-1', WS_1)],
        [WS_2]: [tab('tab-2', 'pty-2', WS_2)]
      }
    }
    const titles = new Map([
      ['pty-1', 'one'],
      ['pty-2', 'two']
    ])
    const store = {
      getWorkspaceSession: () => session,
      getWorkspaceSessionHostIds: () => [HOST],
      onWorkspaceSessionWritten: () => () => {},
      onWorkspaceSessionOperationEnded: () => () => {}
    }
    const stream = new WorkspaceLayoutStream({
      store: () => store,
      homeHostId: () => HOST,
      liveTitle: (ptyId) => titles.get(ptyId) ?? null
    })
    const subscribe = (windowKey: string) => {
      const events: WorkspaceLayoutStreamEvent[] = []
      const sub = stream.subscribeForWindow({
        windowKey,
        shareOf: (k) =>
          (owners.get(workspaceIdentityOf(HOST, k)) ?? MAIN_WINDOW_KEY) === windowKey
            ? { kind: 'all' }
            : { kind: 'none' },
        onEvent: (event) => events.push(event)
      })
      return { events, sub }
    }
    return { stream, owners, titles, subscribe }
  }

  /** What a renderer does with frames: every seq is last+1, and it tracks which workspaces it draws. */
  function replay(events: readonly WorkspaceLayoutStreamEvent[], snapshotKeys: string[]) {
    const drawn = new Set(snapshotKeys)
    const gaps: number[] = []
    let last = 0
    for (const event of events) {
      const seq = event.seq ?? -1
      if (seq !== last + 1) {
        gaps.push(seq)
      }
      last = seq
      if (event.type !== 'records') {
        continue
      }
      for (const change of event.workspaces) {
        if (change.change === 'removed') {
          drawn.delete(change.key)
        } else if (change.change === 'layout') {
          drawn.add(change.key)
        } else if (!drawn.has(change.key)) {
          gaps.push(-seq) // a partial change for a workspace this window never got whole
        }
      }
    }
    return { drawn: [...drawn].sort(), gaps }
  }

  it('a title change pending at the commit, then a move there and back: gapless and drawn once', () => {
    const h = streamHarness()
    const main = h.subscribe(MAIN_WINDOW_KEY)
    const win = h.subscribe('win-2')

    h.titles.set('pty-2', 'changing during the move')
    h.stream.markLiveTitlesDirty('pty-2')
    h.owners.set(ID_2, 'win-2')
    h.stream.publishOwnerChange([ID_2])

    expect(replay(main.events, [WS_1, WS_2])).toEqual({ drawn: [WS_1], gaps: [] })
    expect(replay(win.events, [])).toEqual({ drawn: [WS_2], gaps: [] })

    h.titles.set('pty-2', 'and on the way back')
    h.stream.markLiveTitlesDirty('pty-2')
    h.owners.delete(ID_2)
    h.stream.publishOwnerChange([ID_2])

    expect(replay(main.events, [WS_1, WS_2])).toEqual({ drawn: [WS_1, WS_2], gaps: [] })
    expect(replay(win.events, [])).toEqual({ drawn: [], gaps: [] })
    main.sub.unsubscribe()
    win.sub.unsubscribe()
  })

  it('a reply names the position of the subscription that asked, with two open for one window', async () => {
    const h = streamHarness()
    const first = h.subscribe(MAIN_WINDOW_KEY)
    h.titles.set('pty-1', 'tick')
    h.stream.markLiveTitlesDirty('pty-1')
    await h.stream.replyAfterCommit(async () => ({}), MAIN_WINDOW_KEY)
    // A second subscription of the same window (a resync that overlaps the old stream).
    const second = h.subscribe(MAIN_WINDOW_KEY)
    h.titles.set('pty-1', 'tock')
    h.stream.markLiveTitlesDirty('pty-1')
    const reply = await h.stream.replyAfterCommit(async () => ({}), MAIN_WINDOW_KEY)
    expect(first.events.at(-1)?.seq).toBe(2)
    expect(second.events.at(-1)?.seq).toBe(1)
    // Whichever stream the renderer is reading, the named frame must be one it receives.
    expect([first.events.at(-1)?.seq, second.events.at(-1)?.seq]).toContain(reply.frameSeq)
    first.sub.unsubscribe()
    second.sub.unsubscribe()
  })
})
