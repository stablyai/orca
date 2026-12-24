// @vitest-environment happy-dom

import type { DragEndEvent } from '@dnd-kit/core'
import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  acquireWebviewsDragPassthrough,
  isWebviewDragPassthroughActive
} from '../../browser-pane/host-guest/drag/webview-drag-passthrough'
import * as dropCommit from './tab-drag-drop-commit'
import { useHeldTabDragEnd } from './use-held-tab-drag-end'

describe('useHeldTabDragEnd', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('keeps webview drag passthrough active until the held drop finishes', () => {
    const callbacks: { onFrame?: () => void } = {}
    const cancelWait = vi.fn()
    vi.spyOn(dropCommit, 'tryHoldMainOwnedTabDragDrop').mockImplementation(({ onFrame }) => {
      callbacks.onFrame = onFrame
      return {
        cancelWait,
        resolved: {
          activeData: {
            kind: 'tab',
            worktreeId: 'wt-1',
            groupId: 'group-right',
            unifiedTabId: 'tab-1',
            visibleTabId: 'tab-1',
            tabType: 'editor',
            label: 'plan.html'
          },
          targetGroupId: 'group-left',
          drop: {
            kind: 'move',
            tabId: 'tab-1',
            groupId: 'group-left'
          }
        }
      }
    })

    const releasePassthrough = acquireWebviewsDragPassthrough()
    const releaseMissedEndFallback = vi.fn()
    const tabDragActiveRef = { current: true }
    const completeEnd = vi.fn()

    try {
      const { result } = renderHook(() =>
        useHeldTabDragEnd({
          worktreeId: 'wt-1',
          tabDragActiveRef,
          dragGeometryRef: { current: null },
          preDragActivationSnapshotRef: { current: null },
          releaseMissedEndFallback,
          releaseWebviewDragPassthrough: releasePassthrough
        })
      )

      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tryHoldMainOwnedTabDragDrop is mocked above.
      const held = result.current.holdDragEnd?.({} as DragEndEvent, completeEnd)
      expect(held).toBe(true)
      expect(releaseMissedEndFallback).toHaveBeenCalledTimes(1)
      expect(isWebviewDragPassthroughActive()).toBe(true)

      callbacks.onFrame?.()
      expect(isWebviewDragPassthroughActive()).toBe(false)
      expect(completeEnd).toHaveBeenCalledTimes(1)
      expect(result.current.consumeHeldDragEnd()).toEqual({
        restoreSnapshot: false,
        sourceRestore: undefined
      })
      expect(cancelWait).not.toHaveBeenCalled()
    } finally {
      releasePassthrough()
    }
  })
})
