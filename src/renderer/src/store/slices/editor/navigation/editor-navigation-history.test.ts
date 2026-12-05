import { describe, expect, it } from 'vitest'
import {
  EMPTY_EDITOR_NAVIGATION_STACK,
  canStepEditorNavigation,
  closeEditorNavigationFile,
  recordEditorNavigation,
  stepEditorNavigation,
  updateEditorNavigationPosition,
  type EditorNavigationStack
} from './editor-navigation-history'

const at = (lineNumber: number, column = 1) => ({ lineNumber, column })

function stackOf(...paths: string[]): EditorNavigationStack {
  return paths.reduce(
    (stack, path, index) => recordEditorNavigation(stack, path, at(index + 1)),
    EMPTY_EDITOR_NAVIGATION_STACK
  )
}

describe('editor navigation history', () => {
  it('appends new files and truncates only the forward tail', () => {
    let stack = stackOf('a.ts', 'b.ts', 'c.ts')
    stack = stepEditorNavigation(stack, 'back').stack
    stack = stepEditorNavigation(stack, 'back').stack
    stack = recordEditorNavigation(stack, 'd.ts', at(40))

    expect(stack.entries.map((entry) => entry.path)).toEqual(['a.ts', 'd.ts'])
    expect(stack.navIndex).toBe(1)
    expect(stack.entries[1].position).toEqual(at(40))
  })

  it('updates the current position without recording ordinary same-file movement', () => {
    const initial = recordEditorNavigation(EMPTY_EDITOR_NAVIGATION_STACK, 'a.ts', at(1))
    const openedAgain = recordEditorNavigation(initial, 'a.ts', at(1))
    const moved = updateEditorNavigationPosition(openedAgain, 'a.ts', at(12, 4))

    expect(openedAgain).toBe(initial)
    expect(moved.entries).toHaveLength(1)
    expect(moved.entries[0].position).toEqual(at(12, 4))
  })

  it('keeps source and destination entries for an intentional same-file jump', () => {
    const initial = updateEditorNavigationPosition(
      recordEditorNavigation(EMPTY_EDITOR_NAVIGATION_STACK, 'a.ts', at(1)),
      'a.ts',
      at(8, 3)
    )
    const jumped = recordEditorNavigation(initial, 'a.ts', at(80, 2), {
      intentional: true
    })

    expect(jumped.entries.map((entry) => entry.position)).toEqual([at(8, 3), at(80, 2)])
    expect(jumped.navIndex).toBe(1)
  })

  it('moves to the last occurrence on a circle without cutting the tail', () => {
    let stack = recordEditorNavigation(EMPTY_EDITOR_NAVIGATION_STACK, 'a.ts', at(1))
    stack = recordEditorNavigation(stack, 'a.ts', at(30), { intentional: true })
    stack = recordEditorNavigation(stack, 'b.ts', at(20))
    stack = recordEditorNavigation(stack, 'c.ts', at(40))
    stack = recordEditorNavigation(stack, 'b.ts', at(99))

    expect(stack.entries.map((entry) => entry.path)).toEqual(['a.ts', 'a.ts', 'b.ts', 'c.ts'])
    expect(stack.navIndex).toBe(2)
    expect(stack.entries[2].position).toEqual(at(20))
    expect(canStepEditorNavigation(stack, 'forward')).toBe(true)
  })

  it('saves the live position before stepping back and forward', () => {
    const initial = stackOf('a.ts', 'b.ts')
    const back = stepEditorNavigation(initial, 'back', {
      path: 'b.ts',
      position: at(22, 7)
    })

    expect(back.target).toEqual({ path: 'a.ts', position: at(1) })
    expect(back.stack.entries[1].position).toEqual(at(22, 7))

    const forward = stepEditorNavigation(back.stack, 'forward', {
      path: 'a.ts',
      position: at(9, 2)
    })
    expect(forward.target).toEqual({ path: 'b.ts', position: at(22, 7) })
    expect(forward.stack.entries[0].position).toEqual(at(9, 2))
  })

  it('does not create a point when navigation comes from history', () => {
    const initial = stackOf('a.ts', 'b.ts')
    const next = recordEditorNavigation(initial, 'c.ts', at(50), { fromHistory: true })

    expect(next).toBe(initial)
  })

  it('closes a file from its last occurrence while preserving earlier visits', () => {
    let stack = recordEditorNavigation(EMPTY_EDITOR_NAVIGATION_STACK, 'a.ts', at(1))
    stack = recordEditorNavigation(stack, 'a.ts', at(30), { intentional: true })
    stack = recordEditorNavigation(stack, 'b.ts', at(20))
    stack = recordEditorNavigation(stack, 'c.ts', at(40))
    const closed = closeEditorNavigationFile(stack, 'b.ts', true)

    expect(closed.entries.map((entry) => entry.path)).toEqual(['a.ts', 'a.ts'])
    expect(closed.navIndex).toBe(1)

    const reopened = recordEditorNavigation(closed, 'a.ts', at(10))
    expect(reopened.entries.map((entry) => entry.path)).toEqual(['a.ts', 'a.ts'])
    expect(canStepEditorNavigation(reopened, 'back')).toBe(true)
    expect(stepEditorNavigation(reopened, 'back').target).toEqual({
      path: 'a.ts',
      position: at(1)
    })
  })

  it('clears the stack after the last editor tab closes', () => {
    const stack = stackOf('a.ts', 'b.ts')

    expect(closeEditorNavigationFile(stack, 'b.ts', false)).toBe(EMPTY_EDITOR_NAVIGATION_STACK)
  })

  it('keeps worktree stacks independent', () => {
    let first = stackOf('a.ts', 'b.ts')
    let second = stackOf('other.ts')
    first = stepEditorNavigation(first, 'back').stack
    second = recordEditorNavigation(second, 'a.ts', at(70))

    expect(first.entries.map((entry) => entry.path)).toEqual(['a.ts', 'b.ts'])
    expect(first.navIndex).toBe(0)
    expect(second.entries.map((entry) => entry.path)).toEqual(['other.ts', 'a.ts'])
    expect(second.navIndex).toBe(1)
  })

  it('ignores model switches and only accepts cursor updates for the current history path', () => {
    const initial = stackOf('a.ts', 'b.ts')
    const afterTabSwitch = updateEditorNavigationPosition(initial, 'a.ts', at(18))

    expect(afterTabSwitch).toBe(initial)
    expect(afterTabSwitch.entries).toHaveLength(2)
    expect(canStepEditorNavigation(afterTabSwitch, 'back')).toBe(true)
    expect(canStepEditorNavigation(afterTabSwitch, 'forward')).toBe(false)
  })
})
