import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { registerAppWindow } from '../../window/app-window-registry'
import {
  BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD,
  BackendRuntimeControlNotifyParamsSchema
} from '../../../shared/backend/backend-control-lane'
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

function open(id: number, kind: 'main' | 'workspace' | 'dashboard') {
  let visible = true
  let focused = false
  const window = Object.assign(new EventEmitter(), {
    id: id * 10,
    isVisible: () => visible,
    isFocused: () => focused,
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
    crash() {
      window.webContents.emit('render-process-gone')
    },
    reload() {
      window.webContents.emit('did-finish-load')
    },
    focus() {
      focused = true
      window.emit('focus')
    },
    blur() {
      focused = false
      window.emit('blur')
    },
    show() {
      visible = true
      window.emit('show')
    },
    hide() {
      visible = false
      window.emit('hide')
    },
    close() {
      window.emit('closed')
    }
  }
}

it('only full windows own worktrees or keep watchers visible across reconnects', () => {
  const states: unknown[] = []
  const bridge = installBackendWorktreeVisibility({
    async callRuntimeControl(method, params) {
      expect(method).toBe(BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD)
      states.push(BackendRuntimeControlNotifyParamsSchema.parse(params).args[0])
    }
  })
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
    secondary.show()
    main.hide()
    expect(states.at(-1)).toMatchObject({ live: true, visible: true })
    bridge.connectionChanged(false)
    secondary.hide()
    bridge.connectionChanged(true)
    expect(states.at(-1)).toMatchObject({ live: true, visible: false })
    secondary.crash()
    expect(states.at(-1)).toMatchObject({
      windows: expect.arrayContaining([
        expect.objectContaining({ windowKey: 'workspace', kind: 'workspace', crashed: true })
      ])
    })
    secondary.reload()
    expect(states.at(-1)).toMatchObject({
      windows: expect.arrayContaining([
        expect.objectContaining({ windowKey: 'workspace', kind: 'workspace', crashed: false })
      ])
    })
    secondary.close()
    expect(states.at(-1)).toMatchObject({
      windows: [expect.objectContaining({ windowKey: 'main', kind: 'main' })]
    })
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

it('parks a never-shown window even if the OS reports it visible across reconnect', () => {
  const visible: unknown[] = []
  const bridge = installBackendWorktreeVisibility({
    async callRuntimeControl(method, params) {
      expect(method).toBe(BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD)
      const state = BackendRuntimeControlNotifyParamsSchema.parse(params).args[0]
      if (state && typeof state === 'object' && 'visible' in state) {
        visible.push(state.visible)
      }
    }
  })
  const main = open(5, 'main')
  try {
    bridge.connectionChanged(true)
    bridge.connectionChanged(false)
    bridge.connectionChanged(true)
    main.show()
    main.hide()
    expect(visible).toEqual([false, false, true, false])
  } finally {
    main.close()
    bridge.dispose()
  }
})
