import type {
  ActivityMirrorField,
  ActivityMirrorFrame
} from '#shared/window-ownership/activity-window-mirror'
import { isSeamTabMapField } from '@/store/workspace-layout/seam-record-fields'

export type ActivityMirrorTouched = Map<ActivityMirrorField, Set<string>>

type WindowRows = Map<ActivityMirrorField, Map<string, unknown>>

function touch(touched: ActivityMirrorTouched, field: ActivityMirrorField, key: string): void {
  const keys = touched.get(field) ?? new Set<string>()
  keys.add(key)
  touched.set(field, keys)
}

function touchAll(touched: ActivityMirrorTouched, rows: WindowRows): void {
  for (const [field, held] of rows) {
    for (const key of held.keys()) {
      touch(touched, field, key)
    }
  }
}

function hasId(value: unknown): value is { id: unknown } {
  return typeof value === 'object' && value !== null && 'id' in value
}

export class ActivityMirrorRows {
  private readonly byWindow = new Map<string, WindowRows>()

  apply(frame: ActivityMirrorFrame): ActivityMirrorTouched {
    const touched: ActivityMirrorTouched = new Map()
    const previous = this.byWindow.get(frame.windowKey)
    if (!frame.full && !previous) {
      return touched
    }
    let rows = previous ?? new Map()
    if (frame.full) {
      if (previous) {
        touchAll(touched, previous)
      }
      rows = new Map()
      this.byWindow.set(frame.windowKey, rows)
    }
    for (const [field, key, value] of frame.changes) {
      const held = rows.get(field) ?? new Map<string, unknown>()
      rows.set(field, held)
      if (value === null) {
        held.delete(key)
      } else {
        held.set(key, value)
      }
      touch(touched, field, key)
    }
    return touched
  }

  drop(windowKey: string): ActivityMirrorTouched {
    const touched: ActivityMirrorTouched = new Map()
    const rows = this.byWindow.get(windowKey)
    if (rows) {
      this.byWindow.delete(windowKey)
      touchAll(touched, rows)
    }
    return touched
  }

  status(paneKey: string): unknown {
    return this.first('heldStatuses', paneKey) ?? this.first('sharedStatuses', paneKey)
  }

  value(
    field: Exclude<ActivityMirrorField, 'heldStatuses' | 'sharedStatuses'>,
    key: string
  ): unknown {
    const values = this.all(field, key)
    if (values.length < 2) {
      return values[0]
    }
    if (isSeamTabMapField(field)) {
      const tabs = values.flat().filter(hasId)
      return Array.from(new Map(tabs.map((tab) => [tab.id, tab])).values())
    }
    return field === 'remoteAgentOrchestrationByHost' ? Object.assign({}, ...values) : values.at(-1)
  }

  private first(field: ActivityMirrorField, key: string): unknown {
    for (const rows of this.byWindow.values()) {
      const value = rows.get(field)?.get(key)
      if (value !== undefined) {
        return value
      }
    }
    return undefined
  }

  private all(field: ActivityMirrorField, key: string): unknown[] {
    const values: unknown[] = []
    for (const rows of this.byWindow.values()) {
      const value = rows.get(field)?.get(key)
      if (value !== undefined) {
        values.push(value)
      }
    }
    return values
  }
}
