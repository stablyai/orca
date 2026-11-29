import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LayoutApplyReply } from '../../../../../shared/workspace-layout/workspace-layout-command-types'
import { createTestStore } from '../../testing/app-store-test-fixture'
import { makeWorktree } from '../worktrees/worktree.test-fixture'
import {
  isDrawnTabHeld,
  onDrawnTabsRedraw
} from '@/runtime/workspace-layout/intents/layout-owner-drawn-tab-holds'
import { recordTabOrderInLayoutOwner } from './tab-order-layout-owner'

type PendingCall = {
  tabId: string
  answer: (reply: LayoutApplyReply | null) => void
  replied?: () => void
}

const pendingCalls: PendingCall[] = []

vi.mock('@/runtime/workspace-layout/commands/layout-apply-call', () => ({
  callLayoutApply: (
    _target: unknown,
    _worktreeId: string,
    command: { type: string; tabId?: string },
    answer: (reply: LayoutApplyReply | null) => void,
    replied?: () => void
  ) => {
    pendingCalls.push({ tabId: command.tabId ?? '', answer, replied })
  }
}))

const WT = 'repo-1::/work/feature'
const GROUP = 'group-1'

afterEach(() => {
  pendingCalls.length = 0
  vi.useRealTimers()
})

describe('recordTabOrderInLayoutOwner', () => {
  it('holds the whole reordered group until out-of-order and refused moveTab replies all settle, then redraws once', () => {
    vi.useFakeTimers()
    const store = createTestStore()
    const redraws: (readonly string[])[] = []
    const stop = onDrawnTabsRedraw((workspaces) => redraws.push(workspaces))
    try {
      const from = ['t1', 't2', 't3', 't4']
      const to = ['t4', 't3', 't2', 't1']
      recordTabOrderInLayoutOwner(store.getState(), GROUP, { worktreeId: WT, from, to })

      expect(pendingCalls.map((call) => call.tabId)).toEqual(['t4', 't3', 't2'])
      // Every tab in the group (including unmoved t1) stays held across intermediate replies.
      for (const id of to) {
        expect(isDrawnTabHeld(WT, id)).toBe(true)
      }
      expect(redraws).toEqual([])

      // Settle move #3 out of order.
      pendingCalls[2]!.answer({ ok: true, frameSeq: 1, result: {} })
      vi.advanceTimersByTime(0)
      for (const id of to) {
        expect(isDrawnTabHeld(WT, id)).toBe(true)
      }
      expect(redraws).toEqual([])

      // Settle move #1 with a refusal.
      pendingCalls[0]!.answer({ ok: false, code: 'tab_not_found' })
      vi.advanceTimersByTime(0)
      for (const id of to) {
        expect(isDrawnTabHeld(WT, id)).toBe(true)
      }
      expect(redraws).toEqual([])

      // Final reply releases the shared hold and triggers one redraw.
      pendingCalls[1]!.answer({ ok: true, frameSeq: 2, result: {} })
      vi.advanceTimersByTime(0)
      for (const id of to) {
        expect(isDrawnTabHeld(WT, id)).toBe(false)
      }
      expect(redraws).toEqual([[WT]])
    } finally {
      stop()
    }
  })

  it('releases the group hold cleanly when every moveTab send is skipped', () => {
    vi.useFakeTimers()
    const store = createTestStore()
    store.setState({
      repos: [
        {
          id: 'repo-1',
          path: '/work/repo',
          displayName: 'repo',
          badgeColor: '#000',
          addedAt: 0,
          connectionId: 'env-1',
          executionHostId: 'runtime:env-1'
        }
      ],
      worktreesByRepo: {
        'repo-1': [
          makeWorktree({
            id: WT,
            repoId: 'repo-1',
            path: '/work/feature',
            hostId: 'runtime:env-1',
            runtimeOwnerEnvironmentId: 'env-1'
          })
        ]
      }
    })
    const from = ['t1', 't2']
    const to = ['t2', 't1']
    recordTabOrderInLayoutOwner(store.getState(), GROUP, { worktreeId: WT, from, to })

    expect(pendingCalls).toEqual([])
    vi.advanceTimersByTime(0)
    for (const id of to) {
      expect(isDrawnTabHeld(WT, id)).toBe(false)
    }
  })

  it('starts the 15s frame-wait fallback once all moveTab RPCs reply even if frames never arrive', () => {
    vi.useFakeTimers()
    const store = createTestStore()
    const redraws: (readonly string[])[] = []
    const stop = onDrawnTabsRedraw((workspaces) => redraws.push(workspaces))
    try {
      const from = ['t1', 't2', 't3']
      const to = ['t3', 't2', 't1']
      recordTabOrderInLayoutOwner(store.getState(), GROUP, { worktreeId: WT, from, to })

      expect(pendingCalls.length).toBe(2)
      // Wait for main's reply is unbounded: advancing 20s before all replies arrive keeps the hold.
      pendingCalls[0]!.replied?.()
      vi.advanceTimersByTime(20_000)
      for (const id of to) {
        expect(isDrawnTabHeld(WT, id)).toBe(true)
      }
      expect(redraws).toEqual([])

      // Once every RPC has replied, missing frames fall back after 15s.
      pendingCalls[1]!.replied?.()
      vi.advanceTimersByTime(14_999)
      for (const id of to) {
        expect(isDrawnTabHeld(WT, id)).toBe(true)
      }
      vi.advanceTimersByTime(1)
      vi.runOnlyPendingTimers()
      for (const id of to) {
        expect(isDrawnTabHeld(WT, id)).toBe(false)
      }
      expect(redraws).toEqual([[WT]])
    } finally {
      stop()
    }
  })

  it('starts the 15s fallback even when one moveTab RPC rejects without calling replied', () => {
    vi.useFakeTimers()
    const store = createTestStore()
    const redraws: (readonly string[])[] = []
    const stop = onDrawnTabsRedraw((workspaces) => redraws.push(workspaces))
    try {
      const from = ['t1', 't2', 't3']
      const to = ['t3', 't2', 't1']
      recordTabOrderInLayoutOwner(store.getState(), GROUP, { worktreeId: WT, from, to })

      expect(pendingCalls.length).toBe(2)
      // Rejected RPC calls answer(null) without calling replied.
      pendingCalls[0]!.answer(null)
      pendingCalls[1]!.replied?.()

      vi.advanceTimersByTime(14_999)
      for (const id of to) {
        expect(isDrawnTabHeld(WT, id)).toBe(true)
      }
      vi.advanceTimersByTime(1)
      vi.runOnlyPendingTimers()
      for (const id of to) {
        expect(isDrawnTabHeld(WT, id)).toBe(false)
      }
      expect(redraws).toEqual([[WT]])
    } finally {
      stop()
    }
  })
})
