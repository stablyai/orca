import type { EditorNavigationPosition } from './editor-navigation-history'

type LivePosition = {
  worktreeId: string
  fileId: string
  viewStateId?: string
  path: string
  position: EditorNavigationPosition
}

const livePositions = new Map<string, { value: LivePosition; token: symbol }>()

function positionKey(value: Pick<LivePosition, 'worktreeId' | 'fileId' | 'viewStateId'>): string {
  return JSON.stringify([value.worktreeId, value.viewStateId ?? value.fileId])
}

export function trackEditorNavigationPosition(
  initial: Omit<LivePosition, 'position'> & { position: EditorNavigationPosition }
): {
  update: (position: EditorNavigationPosition) => void
  dispose: () => void
} {
  const token = Symbol(initial.fileId)
  const key = positionKey(initial)
  let value = { ...initial, position: { ...initial.position } }
  livePositions.set(key, { value, token })
  return {
    update: (position) => {
      value = { ...value, position: { ...position } }
      if (livePositions.get(key)?.token === token) {
        livePositions.set(key, { value, token })
      }
    },
    dispose: () => {
      if (livePositions.get(key)?.token === token) {
        livePositions.delete(key)
      }
    }
  }
}

export function readEditorNavigationPosition(
  worktreeId: string,
  fileId: string,
  viewStateId?: string
): { path: string; position: EditorNavigationPosition } | null {
  const value = livePositions.get(positionKey({ worktreeId, fileId, viewStateId }))?.value
  return value ? { path: value.path, position: { ...value.position } } : null
}
