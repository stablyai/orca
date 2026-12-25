// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type React from 'react'
import type * as WindowDropModule from '@/lib/workspace/ownership/window-drop'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import type { Bot } from '../../../../../../shared/bot-types'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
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

function pointerDown(row: HTMLDivElement, pointerId: number): React.PointerEvent<HTMLElement> {
  const raw = {
    button: 0,
    pointerId,
    pointerType: 'mouse',
    clientX: 40,
    clientY: 40,
    target: row.firstElementChild,
    currentTarget: row
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: onHandlePointerDown reads only button, pointerId, pointerType, coordinates, target, and currentTarget
  return raw as unknown as React.PointerEvent<HTMLElement>
}

describe('useBotSidebarReorder outside window drop batch snapshot', () => {
  const originalApi = window.api

  afterEach(() => {
    dispatchMock.mockClear()
    window.api = originalApi
  })

  it('keeps the first released batch intact when a second drag starts before dropTarget resolves', async () => {
    let resolveFirstTarget!: (target: string | null) => void
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hook only reads ownership.dropTarget
    window.api = {
      ownership: {
        dropTarget: () =>
          new Promise<string | null>((resolve) => {
            resolveFirstTarget = resolve
          })
      }
    } as unknown as typeof window.api

    const list = document.createElement('div')
    const [row1, row2, row3] = ['bot-1', 'bot-2', 'bot-3'].map(makeRowEl)
    list.append(row1, row2, row3)
    document.body.append(list)

    const entries = [makeBotEntry('bot-1'), makeBotEntry('bot-2'), makeBotEntry('bot-3')]
    const clearFirst = vi.fn()
    const clearSecond = vi.fn()

    const { result, rerender, unmount } = renderHook(
      (props: {
        selectedEntries: readonly BotSidebarSelectionEntry[]
        clearSelection: () => void
      }) =>
        useBotSidebarReorder(entries, { current: list }, true, true, () => {}, undefined, props),
      { initialProps: { selectedEntries: [entries[0], entries[1]], clearSelection: clearFirst } }
    )

    try {
      act(() => result.current.onHandlePointerDown(pointerDown(row1, 1), 'bot-1'))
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
            clientX: -100,
            clientY: 100,
            screenX: -100,
            screenY: 100
          })
        )
      })

      rerender({ selectedEntries: [entries[2]], clearSelection: clearSecond })
      act(() => result.current.onHandlePointerDown(pointerDown(row3, 2), 'bot-3'))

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
