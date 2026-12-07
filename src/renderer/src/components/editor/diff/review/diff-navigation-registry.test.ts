import { describe, expect, it } from 'vitest'
import type { editor } from 'monaco-editor'
import {
  DiffNavigationRegistry,
  type CustomDiffNavigator,
  type MonacoDiffNavigationTarget
} from './diff-navigation-registry'

function createMockCustomSection(label: string, rowIds: string[], log: string[]) {
  let activeIndex = -1
  const select = (idx: number): void => {
    activeIndex = idx
    log.push(`${label}:${rowIds[idx]}`)
  }
  const navigator: CustomDiffNavigator = {
    changeCount: rowIds.length,
    goToNextDiff: () => {
      if (rowIds.length === 0) {
        return
      }
      select(activeIndex < 0 ? 0 : (activeIndex + 1) % rowIds.length)
    },
    goToPreviousDiff: () => {
      if (rowIds.length === 0) {
        return
      }
      select(
        activeIndex < 0 ? rowIds.length - 1 : (activeIndex - 1 + rowIds.length) % rowIds.length
      )
    },
    stepDiff: (direction, options) => {
      if (rowIds.length === 0) {
        return false
      }
      if (options?.fromBoundary) {
        select(direction === 'next' ? 0 : rowIds.length - 1)
        return true
      }
      if (activeIndex < 0) {
        select(direction === 'next' ? 0 : rowIds.length - 1)
        return true
      }
      const next = activeIndex + (direction === 'next' ? 1 : -1)
      if (next < 0 || next >= rowIds.length) {
        return false
      }
      select(next)
      return true
    },
    clearActiveDiff: () => {
      if (activeIndex !== -1) {
        activeIndex = -1
        log.push(`${label}:clear`)
      }
    }
  }
  return {
    navigator,
    getActiveRow: () => (activeIndex >= 0 ? rowIds[activeIndex] : null)
  }
}

function createMockMonacoSection(label: string, lines: number[], log: string[]) {
  let currentLine = 1
  let currentLines = [...lines]
  const updateListeners = new Set<() => void>()
  let directGoToCalls = 0

  const toLineChanges = (): editor.ILineChange[] =>
    currentLines.map((line) => ({
      originalStartLineNumber: line,
      originalEndLineNumber: line,
      modifiedStartLineNumber: line,
      modifiedEndLineNumber: line,
      charChanges: undefined
    }))

  const diffEditor: MonacoDiffNavigationTarget = {
    getLineChanges: () => toLineChanges(),
    goToDiff: (direction) => {
      directGoToCalls += 1
      log.push(`${label}:goToDiff(${direction})`)
    },
    onDidUpdateDiff: (listener) => {
      updateListeners.add(listener)
      return {
        dispose: () => {
          updateListeners.delete(listener)
        }
      }
    },
    getModifiedEditor: () => ({
      getPosition: () => ({ lineNumber: currentLine }),
      setPosition: ({ lineNumber }) => {
        currentLine = lineNumber
        log.push(`${label}:line:${lineNumber}`)
      },
      revealLineInCenterIfOutsideViewport: () => {}
    })
  }

  return {
    diffEditor,
    getDirectGoToCalls: () => directGoToCalls,
    setLines: (next: number[]) => {
      currentLines = [...next]
      for (const listener of updateListeners) {
        listener()
      }
    }
  }
}

describe('DiffNavigationRegistry', () => {
  it('navigates rendered Markdown and Monaco sections in combined-diff order and cleans up on unmount', () => {
    const log: string[] = []
    let latestCount = 0
    const registry = new DiffNavigationRegistry({
      onChangeCountChange: (count) => {
        latestCount = count
      }
    })

    const mdSection0 = createMockCustomSection('md0', ['r0', 'r1'], log)
    const monacoSection1 = createMockMonacoSection('monaco1', [10, 25], log)
    const mdSection2 = createMockCustomSection('md2', ['r2'], log)

    // Register out of visual order to confirm explicit order governs navigation.
    registry.registerCustomDiffNavigator(mdSection2.navigator, { order: 2 })
    registry.registerDiffEditor(monacoSection1.diffEditor, { order: 1 })
    registry.registerCustomDiffNavigator(mdSection0.navigator, { order: 0 })
    expect(latestCount).toBe(5)

    // Step forward through md0 -> monaco1 -> md2 -> wrap back to md0.
    registry.navigate('next')
    registry.navigate('next')
    registry.navigate('next')
    registry.navigate('next')
    registry.navigate('next')
    registry.navigate('next')

    expect(log).toEqual([
      'md0:r0',
      'md0:r1',
      'md0:clear',
      'monaco1:line:10',
      'monaco1:line:25',
      'md2:r2',
      'md2:clear',
      'md0:r0'
    ])

    // Step backward across section boundaries in reverse order.
    log.length = 0
    registry.navigate('previous')
    registry.navigate('previous')
    registry.navigate('previous')
    expect(log).toEqual(['md0:clear', 'md2:r2', 'md2:clear', 'monaco1:line:25', 'monaco1:line:10'])

    // Unregistering one section removes only that section without clearing siblings.
    registry.unregisterCustomDiffNavigator(mdSection0.navigator)
    expect(latestCount).toBe(3)
    monacoSection1.setLines([10])
    expect(latestCount).toBe(2)

    log.length = 0
    registry.navigate('next', monacoSection1.diffEditor)
    expect(log).toEqual(['md2:r2'])

    registry.unregisterDiffEditor(monacoSection1.diffEditor)
    registry.unregisterCustomDiffNavigator(mdSection2.navigator)
    expect(latestCount).toBe(0)
  })

  it('delegates directly to goToDiff when a single Monaco diff editor is registered', () => {
    const log: string[] = []
    const registry = new DiffNavigationRegistry({ onChangeCountChange: () => {} })
    const monacoOnly = createMockMonacoSection('single', [5, 12], log)

    registry.registerDiffEditor(monacoOnly.diffEditor)
    registry.navigate('next')
    registry.navigate('previous')

    expect(monacoOnly.getDirectGoToCalls()).toBe(2)
    expect(log).toEqual(['single:goToDiff(next)', 'single:goToDiff(previous)'])
  })
})
