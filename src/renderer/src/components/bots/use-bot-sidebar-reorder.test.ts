// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type React from 'react'
import type * as WindowDropModule from '@/lib/workspace/ownership/window-drop'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { Bot } from '../../../../shared/bot-types'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

const { dispatchMock } = vi.hoisted(() => ({
  dispatchMock: vi.fn<typeof WindowDropModule.dispatchWindowDropClaims>(async () => ({
    ok: true as const,
    windowKey: 'win-bot-2'
  }))
}))

vi.mock('@/lib/workspace/ownership/window-drop', async (importOriginal) => {
  const actual = await importOriginal<typeof WindowDropModule>()
  return {
    ...actual,
    dispatchWindowDropClaims: (
      ...args: Parameters<typeof WindowDropModule.dispatchWindowDropClaims>
    ) => dispatchMock(...args)
  }
})

import { useBotSidebarReorder } from './use-bot-sidebar-reorder'

function makeBotEntry(id: string): BotSidebarSelectionEntry {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test uses only id/hostId/name/folderWorkspaceId read by useBotSidebarReorder
  const bot = {
    id,
    hostId: LOCAL_EXECUTION_HOST_ID,
    name: id,
    folderWorkspaceId: `fw-${id}`
  } as Bot
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test uses only home.id read by useBotSidebarReorder
  const home = { id: `fw-${id}` } as FolderWorkspace
  return { id, kind: 'bot', bot, home }
}

function makeRowEl(id: string): HTMLDivElement {
  const row = document.createElement('div')
  row.dataset.botSidebarEntry = id
  const handle = document.createElement('div')
  handle.dataset.projectGroupHeaderDragHandle = 'true'
  row.append(handle)
  return row
}

function makePointerDown(
  row: HTMLDivElement,
  pointerId: number,
  clientY: number
): React.PointerEvent<HTMLElement> {
  const raw = {
    button: 0,
    pointerId,
    pointerType: 'mouse',
    clientX: 40,
    clientY,
    target: row.firstElementChild,
    currentTarget: row
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: onHandlePointerDown only reads button, pointerId, pointerType, coordinates, target, and currentTarget
  return raw as unknown as React.PointerEvent<HTMLElement>
}

describe('useBotSidebarReorder outside window drop batch snapshot', () => {
  const originalApi = window.api
  const originalInnerWidth = window.innerWidth
  const originalInnerHeight = window.innerHeight

  afterEach(() => {
    dispatchMock.mockClear()
    window.api = originalApi
    Object.defineProperty(window, 'innerWidth', { value: originalInnerWidth, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: originalInnerHeight, configurable: true })
  })

  it('keeps the first released batch intact when a second drag starts before dropTarget resolves', async () => {
    Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true })
    let resolveFirstTarget!: (target: string | null) => void
    const dropTarget = vi.fn(
      () =>
        new Promise<string | null>((resolve) => {
          resolveFirstTarget = resolve
        })
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hook only reads ownership.dropTarget and updateDropHighlight
    window.api = {
      ownership: { dropTarget, updateDropHighlight: vi.fn() }
    } as unknown as typeof window.api

    const list = document.createElement('div')
    const row1 = makeRowEl('bot-1')
    const row2 = makeRowEl('bot-2')
    const row3 = makeRowEl('bot-3')
    list.append(row1, row2, row3)
    document.body.append(list)

    const entries = [makeBotEntry('bot-1'), makeBotEntry('bot-2'), makeBotEntry('bot-3')]
    const clearFirst = vi.fn()
    const clearSecond = vi.fn()

    const { result, rerender, unmount } = renderHook(
      ({
        selectedEntries,
        clearSelection
      }: {
        selectedEntries: readonly BotSidebarSelectionEntry[]
        clearSelection: () => void
      }) =>
        useBotSidebarReorder(entries, { current: list }, true, true, undefined, {
          selectedEntries,
          clearSelection
        }),
      { initialProps: { selectedEntries: [entries[0], entries[1]], clearSelection: clearFirst } }
    )

    try {
      act(() => {
        result.current.onHandlePointerDown(makePointerDown(row1, 1, 40), 'bot-1')
      })
      act(() => {
        window.dispatchEvent(
          new PointerEvent('pointermove', {
            pointerId: 1,
            pointerType: 'mouse',
            buttons: 1,
            clientX: 60,
            clientY: 40
          })
        )
        window.dispatchEvent(
          new PointerEvent('pointerup', {
            pointerId: 1,
            pointerType: 'mouse',
            clientX: 1100,
            clientY: 300,
            screenX: 1100,
            screenY: 300
          })
        )
      })
      expect(dropTarget).toHaveBeenCalledTimes(1)

      rerender({ selectedEntries: [entries[2]], clearSelection: clearSecond })
      act(() => {
        result.current.onHandlePointerDown(makePointerDown(row3, 2, 120), 'bot-3')
      })

      await act(async () => {
        resolveFirstTarget('win-bot-2')
        await Promise.resolve()
        await Promise.resolve()
      })

      expect(dispatchMock).toHaveBeenCalledTimes(1)
      const [dispatchedItems, target, , options] = dispatchMock.mock.calls[0]!
      expect(target).toBe('win-bot-2')
      expect(
        dispatchedItems.map((item) => (item.claim.kind === 'bot' ? item.claim.botId : null))
      ).toEqual(['bot-1', 'bot-2'])
      expect(options?.onSuccess).toBe(clearFirst)
    } finally {
      unmount()
      list.remove()
    }
  })
})
