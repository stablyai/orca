// Guards #67559: K pre-ready committed sleep events on reconnect flush in 1 store write, not K.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { toRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import {
  beginSleptRemoteMirroredPtyDropBatch,
  cancelBufferedSleptRemoteMirroredPtyDrops,
  dropSleptRemoteMirroredPtyIds,
  flushSleptRemoteMirroredPtyDropBatch
} from './slept-remote-pty-drop-batch'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'

const ENV = 'env-perf-sleep-batch'

function seedFleet(count: number) {
  const tabsByWorktree: Record<string, TerminalTab[]> = {}
  const ptyIdsByTabId: Record<string, string[]> = {}
  for (let i = 0; i < count; i += 1) {
    const worktreeId = `repo::/wt-${i}`
    const tabId = `tab-${i}`
    const ptyId = toRemoteRuntimePtyId(`term-${i}`, ENV)
    tabsByWorktree[worktreeId] = [makeTab({ id: tabId, worktreeId, ptyId })]
    ptyIdsByTabId[tabId] = [ptyId]
  }
  useAppStore.setState({ tabsByWorktree, ptyIdsByTabId })
}

describe('slept remote PTY drop batching (performance contract)', () => {
  const initialTabs = useAppStore.getState().tabsByWorktree
  const initialPtyIds = useAppStore.getState().ptyIdsByTabId

  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    flushSleptRemoteMirroredPtyDropBatch(ENV)
    useAppStore.setState({ tabsByWorktree: initialTabs, ptyIdsByTabId: initialPtyIds })
  })

  it.each([100, 1_000])(
    'coalesces %i pre-ready committed sleep drops into 1 ptyIdsByTabId store write',
    (count) => {
      seedFleet(count)

      let ptyMapWrites = 0
      let prevPtyIds = useAppStore.getState().ptyIdsByTabId
      const unsub = useAppStore.subscribe((state) => {
        if (state.ptyIdsByTabId !== prevPtyIds) {
          prevPtyIds = state.ptyIdsByTabId
          ptyMapWrites += 1
        }
      })

      try {
        const token = beginSleptRemoteMirroredPtyDropBatch(ENV)
        for (let i = 0; i < count; i += 1) {
          dropSleptRemoteMirroredPtyIds(ENV, `repo::/wt-${i}`, [
            toRemoteRuntimePtyId(`term-${i}`, ENV)
          ])
        }
        // A woken event before `ready` cancels the buffered drop for that terminal.
        const wokenPtyId = toRemoteRuntimePtyId('term-0', ENV)
        cancelBufferedSleptRemoteMirroredPtyDrops(ENV, 'repo::/wt-0', [wokenPtyId])
        expect(ptyMapWrites).toBe(0)

        flushSleptRemoteMirroredPtyDropBatch(ENV, token)
        expect(ptyMapWrites).toBe(1)
        expect(useAppStore.getState().ptyIdsByTabId['tab-0']).toEqual([wokenPtyId])
        expect(useAppStore.getState().ptyIdsByTabId['tab-1']).toEqual([])
        expect(useAppStore.getState().ptyIdsByTabId[`tab-${count - 1}`]).toEqual([])

        // Post-ready live sleep applies immediately in 1 store write.
        dropSleptRemoteMirroredPtyIds(ENV, 'repo::/wt-0', [wokenPtyId])
        expect(ptyMapWrites).toBe(2)
        expect(useAppStore.getState().ptyIdsByTabId['tab-0']).toEqual([])
      } finally {
        unsub()
      }
    }
  )
})
