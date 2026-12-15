import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { registerAppWindow } from '../../window/app-window-registry'
import { BackendRuntimeCoreIpcNotifyParamsSchema } from '../../../shared/backend/backend-runtime-contract'
import {
  installBackendWorktreeVisibility,
  worktreeSenderWindow
} from './backend-worktree-visibility'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    BrowserWindow: {},
    powerMonitor: Object.assign(new EventEmitter(), { isOnBatteryPower: () => false })
  }
})

it('only full windows own worktrees or keep watchers visible across reconnects', () => {
  const states: unknown[] = []
  const bridge = installBackendWorktreeVisibility({
    async callRuntimeControl(_, params) {
      states.push(BackendRuntimeCoreIpcNotifyParamsSchema.parse(params).args[0])
    }
  })
  function open(id: number, kind: 'main' | 'workspace' | 'dashboard') {
    let visible = true
    const window = Object.assign(new EventEmitter(), {
      isVisible: () => visible,
      isDestroyed: () => false,
      webContents: Object.assign(new EventEmitter(), { id, isDestroyed: () => false })
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Registry and visibility use only the supplied lifetime and visibility methods.
    const entry = registerAppWindow(window as unknown as BrowserWindow, {
      kind,
      restore: 'none',
      windowKey: kind
    })
    return {
      sender: entry.window.webContents,
      hide() {
        visible = false
        window.emit('hide')
      },
      close() {
        window.emit('closed')
      }
    }
  }
  const main = open(1, 'main')
  const secondary = open(2, 'workspace')
  const companion = open(3, 'dashboard')
  try {
    expect(worktreeSenderWindow(secondary.sender)).toEqual({
      kind: 'workspace',
      windowKey: 'workspace'
    })
    expect(() => worktreeSenderWindow(companion.sender)).toThrow('full window')
    bridge.connectionChanged(true)
    main.hide()
    expect(states.at(-1)).toMatchObject({ live: true, visible: true })
    bridge.connectionChanged(false)
    secondary.hide()
    bridge.connectionChanged(true)
    expect(states.at(-1)).toMatchObject({ live: true, visible: false })
    secondary.close()
    expect(() => worktreeSenderWindow(secondary.sender)).toThrow('full window')
    main.close()
    expect(states.at(-1)).toMatchObject({ live: false, visible: false })
  } finally {
    bridge.dispose()
    main.close()
    secondary.close()
    companion.close()
  }
})
