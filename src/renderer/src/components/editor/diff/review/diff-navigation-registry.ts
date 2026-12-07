import type { editor } from 'monaco-editor'

export type DiffNavigationDirection = 'next' | 'previous'
export type DiffNavigationRegistrationOptions = { order?: number }

export type CustomDiffNavigator = {
  changeCount: number
  goToPreviousDiff: () => void
  goToNextDiff: () => void
  stepDiff?: (direction: DiffNavigationDirection, options?: { fromBoundary?: boolean }) => boolean
  clearActiveDiff?: () => void
}

export type MonacoDiffNavigationTarget = Pick<
  editor.IStandaloneDiffEditor,
  'getLineChanges' | 'goToDiff' | 'onDidUpdateDiff'
> & {
  getContainerDomNode?: () => HTMLElement
  getModifiedEditor?: () => {
    getPosition?: () => { lineNumber: number } | null
    setPosition?: (pos: { lineNumber: number; column: number }) => void
    revealLineInCenterIfOutsideViewport?: (lineNumber: number) => void
  }
}

export type DiffNavigationTargetId = MonacoDiffNavigationTarget | CustomDiffNavigator

type EntryBase = { order: number; seq: number }
type MonacoEntry = EntryBase & {
  kind: 'monaco'
  id: MonacoDiffNavigationTarget
  editor: MonacoDiffNavigationTarget
  activeChangeIndex: number | null
  disposeListeners: () => void
}
type CustomEntry = EntryBase & {
  kind: 'custom'
  id: CustomDiffNavigator
  navigator: CustomDiffNavigator
  steppedWithoutBoundary: boolean
}
type RegistryEntry = MonacoEntry | CustomEntry
type MonacoShortcutInstaller = (
  editor: MonacoDiffNavigationTarget,
  onNavigate: (direction: DiffNavigationDirection) => void
) => () => void

function getEntryChangeCount(entry: RegistryEntry): number {
  return entry.kind === 'custom'
    ? Math.max(0, entry.navigator.changeCount)
    : (entry.editor.getLineChanges()?.length ?? 0)
}

function clearEntryActiveState(entry: RegistryEntry): void {
  if (entry.kind === 'custom') {
    entry.steppedWithoutBoundary = false
    entry.navigator.clearActiveDiff?.()
  } else {
    entry.activeChangeIndex = null
  }
}

function changeStartLine(change: editor.ILineChange): number {
  return Math.max(1, change.modifiedStartLineNumber || change.modifiedEndLineNumber || 1)
}

function stepMonacoEntry(
  entry: MonacoEntry,
  direction: DiffNavigationDirection,
  fromBoundary: boolean
): boolean {
  const changes = entry.editor.getLineChanges() ?? []
  if (changes.length === 0) {
    entry.activeChangeIndex = null
    return false
  }
  let nextIndex = direction === 'next' ? 0 : changes.length - 1
  if (!fromBoundary) {
    const line = entry.editor.getModifiedEditor?.()?.getPosition?.()?.lineNumber
    const cursorIdx =
      line === undefined
        ? -1
        : changes.findIndex((c) => {
            const start = changeStartLine(c)
            return line >= start && line <= Math.max(start, c.modifiedEndLineNumber || start)
          })
    const currentIdx =
      entry.activeChangeIndex !== null && entry.activeChangeIndex < changes.length
        ? entry.activeChangeIndex
        : cursorIdx
    if (currentIdx >= 0) {
      nextIndex = currentIdx + (direction === 'next' ? 1 : -1)
      if (nextIndex < 0 || nextIndex >= changes.length) {
        entry.activeChangeIndex = null
        return false
      }
    }
  }
  entry.activeChangeIndex = nextIndex
  const targetLine = changeStartLine(changes[nextIndex])
  const modified = entry.editor.getModifiedEditor?.()
  if (modified?.setPosition) {
    modified.setPosition({ lineNumber: targetLine, column: 1 })
    modified.revealLineInCenterIfOutsideViewport?.(targetLine)
  } else {
    entry.editor.goToDiff(direction)
  }
  entry.editor.getContainerDomNode?.()?.scrollIntoView?.({ block: 'nearest' })
  return true
}

function stepEntry(
  entry: RegistryEntry,
  direction: DiffNavigationDirection,
  fromBoundary: boolean
): boolean {
  if (entry.kind === 'monaco') {
    return stepMonacoEntry(entry, direction, fromBoundary)
  }
  if (entry.navigator.changeCount <= 0) {
    return false
  }
  if (entry.navigator.stepDiff) {
    return entry.navigator.stepDiff(direction, { fromBoundary })
  }
  if (!fromBoundary && entry.steppedWithoutBoundary) {
    entry.steppedWithoutBoundary = false
    return false
  }
  entry.steppedWithoutBoundary = true
  if (direction === 'next') {
    entry.navigator.goToNextDiff()
  } else {
    entry.navigator.goToPreviousDiff()
  }
  return true
}

export class DiffNavigationRegistry {
  private readonly entries = new Map<DiffNavigationTargetId, RegistryEntry>()
  private activeTargetId: DiffNavigationTargetId | null = null
  private nextSeq = 0
  private readonly onChangeCountChange: (count: number) => void
  private readonly installMonacoShortcut?: MonacoShortcutInstaller

  constructor(options: {
    onChangeCountChange: (count: number) => void
    installMonacoShortcut?: MonacoShortcutInstaller
  }) {
    this.onChangeCountChange = options.onChangeCountChange
    this.installMonacoShortcut = options.installMonacoShortcut
  }

  private emitChangeCount(): void {
    this.onChangeCountChange(this.getTotalChangeCount())
  }

  private clearActiveTarget(): void {
    const current = this.activeTargetId ? this.entries.get(this.activeTargetId) : undefined
    if (current) {
      clearEntryActiveState(current)
    }
    this.activeTargetId = null
  }

  private removeEntry(id: DiffNavigationTargetId, kind: RegistryEntry['kind']): void {
    const existing = this.entries.get(id)
    if (existing?.kind !== kind) {
      return
    }
    if (existing.kind === 'monaco') {
      existing.disposeListeners()
    }
    this.entries.delete(id)
    if (this.activeTargetId === id) {
      this.activeTargetId = null
    }
    this.emitChangeCount()
  }

  getTotalChangeCount(): number {
    let total = 0
    for (const entry of this.entries.values()) {
      total += getEntryChangeCount(entry)
    }
    return total
  }

  registerDiffEditor(
    diffEditor: MonacoDiffNavigationTarget,
    options?: DiffNavigationRegistrationOptions
  ): void {
    const order = options?.order ?? 0
    const existing = this.entries.get(diffEditor)
    if (existing?.kind === 'monaco') {
      existing.order = order
      this.emitChangeCount()
      return
    }
    const updateSub = diffEditor.onDidUpdateDiff(() => {
      if (this.entries.has(diffEditor)) {
        this.emitChangeCount()
      }
    })
    const shortcutCleanup = this.installMonacoShortcut?.(diffEditor, (direction) =>
      this.navigate(direction, diffEditor)
    )
    this.entries.set(diffEditor, {
      kind: 'monaco',
      id: diffEditor,
      editor: diffEditor,
      order,
      seq: this.nextSeq++,
      activeChangeIndex: null,
      disposeListeners: () => {
        updateSub.dispose()
        shortcutCleanup?.()
      }
    })
    this.emitChangeCount()
  }

  unregisterDiffEditor(diffEditor: MonacoDiffNavigationTarget): void {
    this.removeEntry(diffEditor, 'monaco')
  }

  registerCustomDiffNavigator(
    navigator: CustomDiffNavigator,
    options?: DiffNavigationRegistrationOptions
  ): void {
    const order = options?.order ?? 0
    const existing = this.entries.get(navigator)
    if (existing?.kind === 'custom') {
      existing.order = order
      this.emitChangeCount()
      return
    }
    this.entries.set(navigator, {
      kind: 'custom',
      id: navigator,
      navigator,
      order,
      seq: this.nextSeq++,
      steppedWithoutBoundary: false
    })
    this.emitChangeCount()
  }

  unregisterCustomDiffNavigator(navigator: CustomDiffNavigator): void {
    this.removeEntry(navigator, 'custom')
  }

  navigate(direction: DiffNavigationDirection, fromTargetId?: DiffNavigationTargetId): void {
    const navigable = [...this.entries.values()]
      .sort((a, b) => a.order - b.order || a.seq - b.seq)
      .filter((entry) => getEntryChangeCount(entry) > 0)
    if (navigable.length === 0) {
      return
    }
    if (navigable.length === 1) {
      const only = navigable[0]
      if (this.activeTargetId !== null && this.activeTargetId !== only.id) {
        this.clearActiveTarget()
      }
      this.activeTargetId = only.id
      if (only.kind === 'monaco') {
        only.editor.goToDiff(direction)
      } else if (direction === 'next') {
        only.navigator.goToNextDiff()
      } else {
        only.navigator.goToPreviousDiff()
      }
      return
    }
    if (
      fromTargetId !== undefined &&
      this.activeTargetId !== fromTargetId &&
      navigable.some((entry) => entry.id === fromTargetId)
    ) {
      this.clearActiveTarget()
      this.activeTargetId = fromTargetId
    }
    const activeIdx = this.activeTargetId
      ? navigable.findIndex((entry) => entry.id === this.activeTargetId)
      : -1
    if (activeIdx === -1) {
      const target = navigable[direction === 'next' ? 0 : navigable.length - 1]
      this.activeTargetId = target.id
      stepEntry(target, direction, true)
      return
    }
    const current = navigable[activeIdx]
    if (stepEntry(current, direction, false)) {
      return
    }
    clearEntryActiveState(current)
    const delta = direction === 'next' ? 1 : -1
    const next = navigable[(activeIdx + delta + navigable.length) % navigable.length]
    this.activeTargetId = next.id
    stepEntry(next, direction, true)
  }

  dispose(): void {
    for (const entry of this.entries.values()) {
      if (entry.kind === 'monaco') {
        entry.disposeListeners()
      }
    }
    this.entries.clear()
    this.activeTargetId = null
  }
}
