import { describe, expect, it } from 'vitest'
import type { BridgeSnapshot } from '../desktop-script-provider-types'
import { DesktopScriptSnapshotStore } from './desktop-script-snapshot-store'

function snapshot(name: string, pid: number, windowId: number | null): BridgeSnapshot {
  return { app: { name, pid }, windowId, windowIndex: 0 }
}

describe('DesktopScriptSnapshotStore', () => {
  it('keeps window-index snapshots per app', () => {
    const store = new DesktopScriptSnapshotStore()
    store.remember('gedit', snapshot('gedit', 10, null), { windowIndex: 0 })
    store.remember('gnome-calculator', snapshot('gnome-calculator', 20, null), { windowIndex: 0 })

    expect(store.current('gedit', undefined, { windowIndex: 0 })?.app.pid).toBe(10)
    expect(store.current('firefox', undefined, { windowIndex: 0 })).toBeNull()
  })

  it('does not expose an explicit-namespace window id to the default namespace', () => {
    const store = new DesktopScriptSnapshotStore()
    store.remember('Notepad', snapshot('Notepad', 10, 42), { session: 'session-a' })

    expect(store.current('Notepad', 42, {})).toBeNull()
    expect(store.current('Notepad', 42, { session: 'session-a' })?.app.pid).toBe(10)
  })
})
