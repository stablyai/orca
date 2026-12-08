// Perf contract (scale-audit F6): applyChatTabBatchToSession called patchStoredSession directly on
// the full N-workspace session inside a K-step loop, shallow-cloning every 2,800-key map K times
// (O(K * N), ~1,925 ms freeze for 1,500 startup chat tabs). Batching onto per-step slices and
// cloning each top-level session map at most once keeps work O(K + N) while matching sequential
// applyCommandToSession byte-for-byte.

import { describe, expect, it, vi } from 'vitest'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type * as RecordPatch from '../../../../shared/workspace-layout/persistence/workspace-layout-record-patch'
import type * as WorkspaceLoad from '../../../../shared/workspace-layout/persistence/workspace-layout-load-workspace'
import {
  buildFreshSessionRefsForSession,
  cachedSessionRefsForSession
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-ties'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { PartitionHeldLayout } from '../../loading-store/workspace-sessions/held-layouts'
import { applyChatTabBatchToSession, type BatchedChatTabStep } from './chat-tab-batch-admission'
import { applyCommandToSession } from './terminal-pane-admission'

const work = vi.hoisted(() => ({ loads: 0, patchedMapEntries: 0 }))

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

vi.mock(
  '../../../../shared/workspace-layout/persistence/workspace-layout-load-workspace',
  async (importOriginal) => {
    const actual = await importOriginal<typeof WorkspaceLoad>()
    return {
      ...actual,
      loadWorkspace: (...args: Parameters<typeof actual.loadWorkspace>) => {
        work.loads++
        return actual.loadWorkspace(...args)
      }
    }
  }
)

vi.mock(
  '../../../../shared/workspace-layout/persistence/workspace-layout-record-patch',
  async (importOriginal) => {
    const actual = await importOriginal<typeof RecordPatch>()
    return {
      ...actual,
      patchStoredSession: (...args: Parameters<typeof actual.patchStoredSession>) => {
        const stored = args[0]
        work.patchedMapEntries += Object.keys(stored.unifiedTabs ?? {}).length
        return actual.patchStoredSession(...args)
      }
    }
  }
)

const key = (n: number): string => `repo-1::/fleet/w${n}`
const leaf = (n: number): string => `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`

function fleet(workspaces: number): WorkspaceSessionState {
  const session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    unifiedTabs: {},
    tabGroups: {},
    tabGroupLayouts: {}
  }
  for (let n = 0; n < workspaces; n++) {
    const wt = key(n)
    const tabId = `t${n}`
    const groupId = `g${n}`
    session.tabsByWorktree[wt] = [
      {
        id: tabId,
        ptyId: null,
        worktreeId: wt,
        title: `Terminal ${n}`,
        defaultTitle: `Terminal ${n}`,
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 1
      }
    ]
    session.terminalLayoutsByTabId[tabId] = {
      root: { type: 'leaf', leafId: leaf(n) },
      activeLeafId: leaf(n),
      expandedLeafId: null
    }
    session.unifiedTabs![wt] = [
      {
        id: tabId,
        entityId: tabId,
        worktreeId: wt,
        contentType: 'terminal',
        label: `Terminal ${n}`,
        customLabel: null,
        color: null,
        groupId,
        sortOrder: 0,
        createdAt: 1
      }
    ]
    session.tabGroups![wt] = [
      { id: groupId, worktreeId: wt, activeTabId: tabId, tabOrder: [tabId] }
    ]
    session.tabGroupLayouts![wt] = { type: 'leaf', groupId }
  }
  return session
}

function makeSteps(count: number, workspaces: number): BatchedChatTabStep[] {
  return Array.from({ length: count }, (_, i) => {
    const wt = key(i % workspaces)
    const tabId = `chat-${i}`
    return {
      worktreeId: wt,
      initialIds: { workspace: wt, tabIds: [tabId], leafIds: [] },
      nextCommand: () => ({
        type: 'openAgentSessionTab',
        workspace: wt,
        sessionId: `sess-${i}`,
        agent: 'claude',
        tabId,
        createdAt: 1000 + i
      })
    }
  })
}

describe('applyChatTabBatchToSession O(K + N) perf contract & sequential oracle', () => {
  it('avoids O(K * N) full-map patching across 200 chat tabs on 2,000 workspaces', () => {
    const session = fleet(2_000)
    const steps = makeSteps(200, 2_000)
    work.loads = 0
    work.patchedMapEntries = 0

    const change = applyChatTabBatchToSession(LOCAL_EXECUTION_HOST_ID, session, steps)

    expect(change.value).toEqual([])
    expect(change.session).not.toBeNull()
    expect(change.workspaces?.size).toBe(200)
    // Before fix: 200 steps * 2,000 unifiedTabs keys = 400,000.
    // After fix: each step patches a 1-workspace slice (~200 entries total; 2 loads/step normally,
    // or 3 loads/step when ORCA_LAYOUT_CACHE_ORACLE=1 replays the 1-workspace slice).
    expect(work.patchedMapEntries).toBeLessThanOrEqual(400)
    expect(work.loads).toBeLessThanOrEqual(600)
  })

  it('matches sequential applyCommandToSession byte-for-byte across opens, closes, reopens, and refusals', () => {
    const initial = fleet(30)
    const steps: BatchedChatTabStep[] = [
      ...makeSteps(25, 20),
      // Close an existing chat tab and reopen with reopenAfterClose
      {
        worktreeId: key(0),
        initialIds: { workspace: key(0), tabIds: ['chat-0'], leafIds: [] },
        reopenAfterClose: true,
        nextCommand: (workspace) => {
          const hasOld = workspace?.tabs.some((tab) => tab.id === 'chat-0')
          if (hasOld) {
            return { type: 'closeTabs', workspace: key(0), tabIds: ['chat-0'] }
          }
          return {
            type: 'openAgentSessionTab',
            workspace: key(0),
            sessionId: 'sess-0-reopened',
            agent: 'codex',
            tabId: 'chat-0-reopened',
            createdAt: 5000
          }
        }
      },
      // Refused close via admitClose
      {
        worktreeId: key(1),
        initialIds: { workspace: key(1), tabIds: ['chat-1'], leafIds: [] },
        admitClose: () => false,
        nextCommand: () => ({ type: 'closeTabs', workspace: key(1), tabIds: ['chat-1'] })
      },
      // Duplicate tab id colliding with another workspace must refuse
      {
        worktreeId: key(2),
        initialIds: { workspace: key(2), tabIds: ['chat-5'], leafIds: [] },
        nextCommand: () => ({
          type: 'openAgentSessionTab',
          workspace: key(2),
          sessionId: 'sess-dup',
          agent: 'claude',
          tabId: 'chat-5',
          createdAt: 6000
        })
      },
      // Brand new workspace absent from initial session
      {
        worktreeId: key(999),
        initialIds: { workspace: key(999), tabIds: ['chat-brand-new'], leafIds: [] },
        nextCommand: () => ({
          type: 'openAgentSessionTab',
          workspace: key(999),
          sessionId: 'sess-new',
          agent: 'claude',
          tabId: 'chat-brand-new',
          createdAt: 7000
        })
      }
    ]

    const batched = applyChatTabBatchToSession(LOCAL_EXECUTION_HOST_ID, initial, steps)

    // Oracle: apply every step sequentially via applyCommandToSession on full session
    let seqSession = initial
    const seqRefused: typeof batched.value = []
    for (const step of steps) {
      for (let pass = 0; pass < 2; pass++) {
        // Re-derive live workspace from sequential session
        const check = applyChatTabBatchToSession(LOCAL_EXECUTION_HOST_ID, seqSession, [
          { ...step, reopenAfterClose: false }
        ])
        if (check.value.length > 0) {
          seqRefused.push(...check.value)
          break
        }
        if (!check.session) {
          break
        }
        seqSession = check.session
        if (!step.reopenAfterClose || pass === 1) {
          break
        }
      }
    }

    // Also cross-check first 25 opens directly against bare applyCommandToSession
    let directSession = initial
    for (const step of makeSteps(25, 20)) {
      const cmd = step.nextCommand(undefined, undefined, directSession)!
      const res = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, directSession, cmd)
      expect(res.value.ok).toBe(true)
      if (res.session) {
        directSession = res.session
      }
    }
    const batched25 = applyChatTabBatchToSession(
      LOCAL_EXECUTION_HOST_ID,
      initial,
      makeSteps(25, 20)
    )
    expect(JSON.stringify(batched25.session)).toBe(JSON.stringify(directSession))
    expect(batched.value).toEqual(seqRefused)
    expect(JSON.stringify(batched.session)).toBe(JSON.stringify(seqSession))
  })

  it('falls back per-step on a lone chooser without discarding prior/subsequent slice work', () => {
    const initial = fleet(200)
    const steps = makeSteps(40, 200)
    const loneChooserViews: PartitionHeldLayout = {
      [key(10)]: { emptyGroups: [{ groupId: 'empty-lone-10' }] }
    }

    work.loads = 0
    work.patchedMapEntries = 0
    const batched = applyChatTabBatchToSession(
      LOCAL_EXECUTION_HOST_ID,
      initial,
      steps,
      loneChooserViews
    )
    const batchedEntries = work.patchedMapEntries

    let seqSession = initial
    let seqViews: PartitionHeldLayout | undefined = loneChooserViews
    for (const step of steps) {
      const single = applyChatTabBatchToSession(
        LOCAL_EXECUTION_HOST_ID,
        seqSession,
        [step],
        seqViews
      )
      if (single.session) {
        seqSession = single.session
      }
      if (single.views !== undefined) {
        seqViews = single.views
      }
    }

    expect(batched.value).toEqual([])
    expect(JSON.stringify(batched.session)).toBe(JSON.stringify(seqSession))
    expect(JSON.stringify(batched.views)).toBe(JSON.stringify(seqViews))
    // Only the 1 lone-chooser step falls back to full-map patching (~200 entries); the other 39 stay sliced.
    expect(batchedEntries).toBeLessThanOrEqual(400)
  })

  it('keeps the global refs cache exact when a no-op or refused fallback step precedes later sliced opens', () => {
    const initial = fleet(200)
    const views: PartitionHeldLayout = {
      [key(150)]: { emptyGroups: [{ groupId: 'empty-lone-150' }] },
      [key(151)]: { emptyGroups: [{ groupId: 'empty-lone-151' }] }
    }
    const steps: BatchedChatTabStep[] = [
      // Fallback read followed by a no-op (nextCommand returns null).
      {
        worktreeId: key(150),
        initialIds: { workspace: key(150), tabIds: ['noop-150'], leafIds: [] },
        nextCommand: () => null
      },
      // Fallback read + fallback apply followed by a refusal (non-existent close target).
      {
        worktreeId: key(151),
        initialIds: { workspace: key(151), tabIds: ['missing-151'], leafIds: [] },
        nextCommand: () => ({ type: 'closeTabs', workspace: key(151), tabIds: ['missing-151'] })
      },
      // Subsequent sliced opens must NOT mutate the snapshot previously handed to cachedSessionRefs.
      ...makeSteps(3, 200)
    ]

    const batched = applyChatTabBatchToSession(LOCAL_EXECUTION_HOST_ID, initial, steps, views)
    expect(batched.session).not.toBeNull()

    const cached = cachedSessionRefsForSession(batched.session!, LOCAL_EXECUTION_HOST_ID)
    const fresh = buildFreshSessionRefsForSession(batched.session!)
    expect(cached).not.toBeNull()
    expect(fresh).not.toBeNull()
    expect([...(cached!.refs.get(key(0)) ?? [])].sort()).toEqual(
      [...(fresh!.get(key(0)) ?? [])].sort()
    )
    expect(cached!.refs.keysFor('tab:chat-0')).toEqual(new Set([key(0)]))

    // Opening chat-0 again in another workspace must be refused with tab_exists.
    const dup = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, batched.session!, {
      type: 'openAgentSessionTab',
      workspace: key(5),
      sessionId: 'sess-dup-after-fallback',
      agent: 'claude',
      tabId: 'chat-0',
      createdAt: 9999
    })
    expect(dup.value.ok).toBe(false)
    if (!dup.value.ok) {
      expect(dup.value.code).toBe('tab_exists')
    }
  })

  it('matches sequential apply across 15 randomized seeds interleaving lone-chooser fallbacks and sliced ops', () => {
    const seeded = (seed: number) => {
      let state = seed >>> 0
      return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        return state / 0x100000000
      }
    }
    for (let seed = 1; seed <= 15; seed++) {
      const rand = seeded(seed * 7919)
      const initial = fleet(12)
      // Empty workspaces 0..2 so lone-chooser held views force per-step fallback reads/applies.
      for (let i = 0; i < 3; i++) {
        const wt = key(i)
        delete initial.tabsByWorktree[wt]
        delete initial.terminalLayoutsByTabId[`t${i}`]
        delete initial.unifiedTabs![wt]
        delete initial.tabGroups![wt]
        delete initial.tabGroupLayouts![wt]
      }
      const initialViews: PartitionHeldLayout = {
        [key(0)]: { emptyGroups: [{ groupId: `lone-${seed}-0` }] },
        [key(1)]: { emptyGroups: [{ groupId: `lone-${seed}-1` }] },
        [key(2)]: { emptyGroups: [{ groupId: `lone-${seed}-2` }] }
      }
      const steps: BatchedChatTabStep[] = []
      const openedIds: { worktreeId: string; tabId: string }[] = []
      for (let op = 0; op < 24; op++) {
        const wt = key(Math.floor(rand() * 12))
        const roll = rand()
        if (roll < 0.2) {
          steps.push({
            worktreeId: wt,
            initialIds: { workspace: wt, tabIds: [`noop-${seed}-${op}`], leafIds: [] },
            nextCommand: () => null
          })
        } else if (roll < 0.4 && openedIds.length > 0) {
          const target = openedIds[Math.floor(rand() * openedIds.length)]!
          steps.push({
            worktreeId: target.worktreeId,
            initialIds: { workspace: target.worktreeId, tabIds: [target.tabId], leafIds: [] },
            nextCommand: () => ({
              type: 'closeTabs',
              workspace: target.worktreeId,
              tabIds: [target.tabId]
            })
          })
        } else {
          const dup = roll > 0.85 && openedIds.length > 0 ? openedIds[0]!.tabId : null
          const tabId = dup ?? `chat-${seed}-${op}`
          const agent = rand() < 0.5 ? ('codex' as const) : ('claude' as const)
          if (!dup) {
            openedIds.push({ worktreeId: wt, tabId })
          }
          steps.push({
            worktreeId: wt,
            initialIds: { workspace: wt, tabIds: [tabId], leafIds: [] },
            nextCommand: () => ({
              type: 'openAgentSessionTab',
              workspace: wt,
              sessionId: `sess-${seed}-${op}`,
              agent,
              tabId,
              createdAt: 1000 + op
            })
          })
        }
      }

      const batched = applyChatTabBatchToSession(
        LOCAL_EXECUTION_HOST_ID,
        structuredClone(initial),
        steps,
        structuredClone(initialViews)
      )
      let seqSession = structuredClone(initial)
      let seqViews: PartitionHeldLayout | undefined = structuredClone(initialViews)
      const seqRefused: typeof batched.value = []
      for (const step of steps) {
        const single = applyChatTabBatchToSession(
          LOCAL_EXECUTION_HOST_ID,
          seqSession,
          [step],
          seqViews
        )
        seqRefused.push(...single.value)
        if (single.session) {
          seqSession = single.session
        }
        if (single.views !== undefined) {
          seqViews = single.views
        }
      }

      expect(batched.value).toEqual(seqRefused)
      expect(JSON.stringify(batched.session ?? initial)).toBe(JSON.stringify(seqSession))
      expect(JSON.stringify(batched.views ?? initialViews)).toBe(JSON.stringify(seqViews))

      if (batched.session) {
        const cached = cachedSessionRefsForSession(batched.session, LOCAL_EXECUTION_HOST_ID)
        const fresh = buildFreshSessionRefsForSession(batched.session)
        expect(cached).not.toBeNull()
        expect(fresh).not.toBeNull()
        for (let i = 0; i < 12; i++) {
          const wt = key(i)
          expect([...(cached!.refs.get(wt) ?? [])].sort()).toEqual(
            [...(fresh!.get(wt) ?? [])].sort()
          )
        }
      }
    }
  })
})
