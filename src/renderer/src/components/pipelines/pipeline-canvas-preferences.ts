import { canvasPadding, canvasPositionLimit } from './pipeline-canvas-layout'
import type { CanvasPoint } from './pipeline-canvas-routing'
import { jsonString, type CanvasDocument } from './workflow-canvas-document'

type CanvasPreferences = {
  positions: ReadonlyMap<string, CanvasPoint>
  rows: readonly string[]
  completed?: CanvasPoint
  zoom: number
  height: number
}

export const canvasZoom = { min: 50, max: 200, step: 25, initial: 100 }
export const canvasHeight = { min: 144, max: 720, step: 16, initial: 240 }

function preference(value: unknown, { min, max, initial }: typeof canvasZoom) {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
    ? value
    : initial
}

export function canvasPreferencesKey(canvas: CanvasDocument) {
  const project = jsonString(canvas.document.projectId)
  const draft = jsonString(canvas.document.draftId)
  // Authoring uses the local project's workspace catalog. Local storage is scoped to this profile.
  return project && draft ? `orca.pipeline.canvas:${JSON.stringify([project, draft])}` : ''
}

function coordinate(value: unknown): value is number {
  return (
    Number.isInteger(value) &&
    Number(value) >= canvasPadding &&
    Number(value) <= canvasPositionLimit
  )
}

export function readCanvasPreferences(key: string): CanvasPreferences {
  const positions = new Map<string, CanvasPoint>()
  const rows: string[] = []
  const defaults = { positions, rows, zoom: canvasZoom.initial, height: canvasHeight.initial }
  try {
    const stored = key && localStorage.getItem(key)
    if (stored) {
      const parsed = JSON.parse(stored)
      if (Array.isArray(parsed.positions)) {
        for (const entry of parsed.positions.slice(0, 64)) {
          if (
            Array.isArray(entry) &&
            typeof entry[0] === 'string' &&
            coordinate(entry[1]) &&
            coordinate(entry[2])
          ) {
            positions.set(entry[0], { x: entry[1], y: entry[2] })
          }
        }
      }
      if (Array.isArray(parsed.rows)) {
        for (const row of parsed.rows.slice(0, 64)) {
          if (typeof row === 'string' && !rows.includes(row)) {
            rows.push(row)
          }
        }
      }
      const end: unknown = parsed.completed
      return {
        ...defaults,
        completed:
          Array.isArray(end) && coordinate(end[0]) && coordinate(end[1])
            ? { x: end[0], y: end[1] }
            : undefined,
        zoom: preference(parsed.zoom, canvasZoom),
        height: preference(parsed.height, canvasHeight)
      }
    }
  } catch {
    // Fall back to automatic layout when local preferences are inaccessible.
  }
  return defaults
}

export function saveCanvasPreferences(key: string, preferences: CanvasPreferences) {
  try {
    if (key) {
      localStorage.setItem(
        key,
        JSON.stringify({
          positions: Array.from(preferences.positions, ([id, { x, y }]) => [id, x, y]),
          rows: preferences.rows,
          completed: preferences.completed && [preferences.completed.x, preferences.completed.y],
          zoom: preferences.zoom,
          height: preferences.height
        })
      )
      return true
    }
  } catch {
    // Keep the current layout in memory if storage is unavailable.
  }
  return false
}
