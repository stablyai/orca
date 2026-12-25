// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import type React from 'react'
import { describe, expect, it } from 'vitest'
import { useBotSidebarSelection, type BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

function makeEntry(id: string): BotSidebarSelectionEntry {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selection reads only ids, the home key and which bot object it is.
  return { id, kind: 'bot', bot: { id }, home: { id } } as BotSidebarSelectionEntry
}

const isMac = navigator.userAgent.includes('Mac')
const ENTRIES = ['a', 'b', 'c'].map(makeEntry)

describe('useBotSidebarSelection', () => {
  it('clears only the selection a batch action started from', () => {
    const { result } = renderHook(() =>
      useBotSidebarSelection({ entries: ENTRIES, activeWorkspaceId: null, activeGroupId: null })
    )
    const row = (index: number) => result.current.selectionForEntry(ENTRIES[index]!)
    const toggle = (index: number) =>
      act(() => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a gesture reads only modifier keys and stops the event.
        const event = {
          metaKey: isMac,
          ctrlKey: !isMac,
          shiftKey: false,
          preventDefault: () => {},
          stopPropagation: () => {}
        } as React.MouseEvent<HTMLElement>
        row(index).onSelectionGesture(event)
      })
    const selected = () => result.current.selectedEntries.map(({ id }) => id)

    toggle(0)
    toggle(1)
    const clearFirst = row(0).onClearSelection
    toggle(1)
    toggle(2)
    expect(selected()).toEqual(['a', 'c'])
    act(() => clearFirst())
    expect(selected()).toEqual(['a', 'c'])
    act(() => row(0).onClearSelection())
    expect(selected()).toEqual([])
  })
})
