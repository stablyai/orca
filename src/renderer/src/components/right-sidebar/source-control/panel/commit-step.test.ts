// @vitest-environment happy-dom
import type React from 'react'
import { describe, expect, it, vi } from 'vitest'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import type { GitHistoryItem } from '../../../../../../shared/git/history/git-history-types'
import { adjacentCommitScope, handleCommitStepShortcut } from './commit-step'
import type { SourceControlChangeScope } from './change-scope'

const NEWEST: GitHistoryItem = {
  id: '7a883f1700000000000000000000000000000000',
  parentIds: ['4be1f02000000000000000000000000000000000'],
  subject: 'Polish settings navigation',
  message: 'Polish settings navigation'
}
const PICKED: GitHistoryItem = {
  id: '4be1f02000000000000000000000000000000000',
  parentIds: ['1ca6a06000000000000000000000000000000000'],
  subject: 'Move settings sections into tabs',
  message: 'Move settings sections into tabs'
}
const OLDEST: GitHistoryItem = {
  id: '1ca6a06000000000000000000000000000000000',
  parentIds: [],
  subject: 'Add settings route tests',
  message: 'Add settings route tests'
}

const PAGE = [NEWEST, PICKED, OLDEST]
const SCOPE: SourceControlChangeScope = {
  kind: 'commit',
  commit: PICKED,
  pickedBaseOid: 'b1',
  pickedFromBranchPage: true
}

const IS_MAC = getShortcutPlatform() === 'darwin'

function chord(
  key: string,
  target: EventTarget = document.createElement('button')
): {
  event: React.KeyboardEvent<HTMLElement>
  preventDefault: () => void
} {
  const preventDefault = vi.fn()
  const stopPropagation = vi.fn()
  const event = {
    key,
    shiftKey: true,
    altKey: false,
    metaKey: IS_MAC,
    ctrlKey: !IS_MAC,
    defaultPrevented: false,
    target,
    nativeEvent: { isComposing: false },
    preventDefault,
    stopPropagation
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only the fields above.
  return { event: event as unknown as React.KeyboardEvent<HTMLElement>, preventDefault }
}

describe('adjacentCommitScope', () => {
  it('steps to the older commit by the next page item and to the newer one by the previous', () => {
    expect(adjacentCommitScope(SCOPE, PAGE, 'older')?.commit.id).toBe(OLDEST.id)
    expect(adjacentCommitScope(SCOPE, PAGE, 'newer')?.commit.id).toBe(NEWEST.id)
  })

  it('keeps the pick’s page and stops at the page’s ends', () => {
    const older = adjacentCommitScope(SCOPE, PAGE, 'older')
    expect(older?.pickedBaseOid).toBe('b1')
    expect(older?.pickedFromBranchPage).toBe(true)
    expect(adjacentCommitScope({ ...SCOPE, commit: OLDEST }, PAGE, 'older')).toBeNull()
    expect(adjacentCommitScope({ ...SCOPE, commit: NEWEST }, PAGE, 'newer')).toBeNull()
  })
})

describe('handleCommitStepShortcut', () => {
  it('steps the picked commit on the arrow chord', () => {
    const onScopeChange = vi.fn()
    const { event, preventDefault } = chord('ArrowLeft')
    expect(handleCommitStepShortcut(event, SCOPE, PAGE, onScopeChange)).toBe(true)
    expect(onScopeChange).toHaveBeenCalledWith(expect.objectContaining({ commit: OLDEST }))
    expect(preventDefault).toHaveBeenCalled()
  })

  it('leaves the chord to a text field the user is typing in', () => {
    const onScopeChange = vi.fn()
    const { event } = chord('ArrowLeft', document.createElement('input'))
    expect(handleCommitStepShortcut(event, SCOPE, PAGE, onScopeChange)).toBe(false)
    expect(onScopeChange).not.toHaveBeenCalled()
  })
})
