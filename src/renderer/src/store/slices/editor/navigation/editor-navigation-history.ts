export type EditorNavigationPosition = {
  lineNumber: number
  column: number
}

export type EditorNavigationEntry = {
  path: string
  position: EditorNavigationPosition
}

export type EditorNavigationStack = {
  entries: readonly EditorNavigationEntry[]
  navIndex: number
}

export type EditorNavigationRecordOptions = {
  intentional?: boolean
  fromHistory?: boolean
}

export const EMPTY_EDITOR_NAVIGATION_STACK: EditorNavigationStack = {
  entries: [],
  navIndex: -1
}

function samePosition(left: EditorNavigationPosition, right: EditorNavigationPosition): boolean {
  return left.lineNumber === right.lineNumber && left.column === right.column
}

function appendEntry(
  stack: EditorNavigationStack,
  path: string,
  position: EditorNavigationPosition
): EditorNavigationStack {
  const entries = [
    ...stack.entries.slice(0, stack.navIndex + 1),
    { path, position: { ...position } }
  ]
  return { entries, navIndex: entries.length - 1 }
}

export function recordEditorNavigation(
  stack: EditorNavigationStack,
  path: string,
  position: EditorNavigationPosition,
  options: EditorNavigationRecordOptions = {}
): EditorNavigationStack {
  if (options.fromHistory) {
    return stack
  }
  const current = stack.entries[stack.navIndex]
  if (current?.path === path) {
    return options.intentional ? appendEntry(stack, path, position) : stack
  }

  for (let index = stack.entries.length - 1; index >= 0; index -= 1) {
    if (stack.entries[index].path === path) {
      return index === stack.navIndex ? stack : { ...stack, navIndex: index }
    }
  }
  return appendEntry(stack, path, position)
}

export function updateEditorNavigationPosition(
  stack: EditorNavigationStack,
  path: string,
  position: EditorNavigationPosition
): EditorNavigationStack {
  const current = stack.entries[stack.navIndex]
  if (!current || current.path !== path || samePosition(current.position, position)) {
    return stack
  }
  const entries = [...stack.entries]
  entries[stack.navIndex] = { ...current, position: { ...position } }
  return { ...stack, entries }
}

export function stepEditorNavigation(
  stack: EditorNavigationStack,
  direction: 'back' | 'forward',
  current?: { path: string; position: EditorNavigationPosition } | null
): { stack: EditorNavigationStack; target: EditorNavigationEntry | null } {
  const positioned = current
    ? updateEditorNavigationPosition(stack, current.path, current.position)
    : stack
  const targetIndex = positioned.navIndex + (direction === 'back' ? -1 : 1)
  if (targetIndex < 0 || targetIndex >= positioned.entries.length) {
    return { stack: positioned, target: null }
  }
  return {
    stack: { ...positioned, navIndex: targetIndex },
    target: positioned.entries[targetIndex]
  }
}

export function closeEditorNavigationFile(
  stack: EditorNavigationStack,
  path: string,
  hasOpenEditorTabs: boolean
): EditorNavigationStack {
  if (!hasOpenEditorTabs) {
    return EMPTY_EDITOR_NAVIGATION_STACK
  }
  let lastIndex = -1
  for (let index = stack.entries.length - 1; index >= 0; index -= 1) {
    if (stack.entries[index].path === path) {
      lastIndex = index
      break
    }
  }
  if (lastIndex === -1) {
    return stack
  }
  const entries = stack.entries.slice(0, lastIndex)
  return {
    entries,
    navIndex: Math.min(stack.navIndex, entries.length - 1)
  }
}

export function canStepEditorNavigation(
  stack: EditorNavigationStack | undefined,
  direction: 'back' | 'forward'
): boolean {
  if (!stack) {
    return false
  }
  return direction === 'back'
    ? stack.navIndex > 0
    : stack.navIndex >= 0 && stack.navIndex < stack.entries.length - 1
}
