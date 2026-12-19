import type { IpcMainInvokeEvent } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RendererShutdownCheckpointService } from '../../core-desktop/renderer-shutdown-checkpoint-service'
import type { Store } from '../../persistence/loading-store/store'
import { SimulatorHardwareKeyboardSync } from '../../emulator/simulator-hardware-keyboard-layout'
import { registerAppHandlers } from '../app'

const originalPlatform = process.platform

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: IpcMainInvokeEvent) => Promise<unknown>>(),
  readMacKeyboardLayoutSnapshot: vi.fn(),
  readKeyboardInputSourceId: vi.fn(),
  readCurrentKeyboardLayoutSourceId: vi.fn(),
  runProcess: vi.fn()
}))

vi.mock('electron', () => ({
  app: {},
  BrowserWindow: {},
  dialog: {},
  ipcMain: {
    handle: (channel: string, handler: (event: IpcMainInvokeEvent) => Promise<unknown>) =>
      mocks.handlers.set(channel, handler),
    on: () => {}
  }
}))
vi.mock('@orca/process-host', () => ({ runProcess: mocks.runProcess }))
vi.mock('./macos-keyboard-layout-snapshot', () => ({
  readMacKeyboardLayoutSnapshot: mocks.readMacKeyboardLayoutSnapshot
}))
vi.mock('./macos-keyboard-input-source', () => ({
  readCommandStdout: vi.fn(),
  readKeyboardInputSourceId: mocks.readKeyboardInputSourceId,
  readCurrentKeyboardLayoutSourceId: mocks.readCurrentKeyboardLayoutSourceId
}))
vi.mock('./macos-keyboard-layout-change-notifications', () => ({
  registerMacKeyboardLayoutChangeNotifications: () => () => {}
}))
vi.mock('./macos-symbolic-hotkeys-probe', () => ({
  registerMacSymbolicHotkeysProbeHandler: () => {}
}))
vi.mock('../renderer-shutdown-checkpoint', () => ({
  registerRendererShutdownCheckpointHandler: () => {}
}))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: app:getKeyboardInputSourceId never reads the IPC event.
const event = { sender: {} } as IpcMainInvokeEvent

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
  mocks.handlers.clear()
  vi.clearAllMocks()
  registerAppHandlers(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: app:getKeyboardInputSourceId never touches store or checkpoints.
    {} as Store,
    {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: checkpoint service is unused by keyboard handlers.
      rendererCheckpoint: {} as RendererShutdownCheckpointService
    }
  )
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
})

describe('app:getKeyboardInputSourceId', () => {
  it('prefers the in-process native snapshot over the defaults subprocess', async () => {
    mocks.readMacKeyboardLayoutSnapshot.mockReturnValue({
      inputSourceId: 'com.apple.inputmethod.Kotoeri.RomajiTyping.Japanese',
      layoutSourceId: 'com.apple.keylayout.ABC',
      keyCharacters: {}
    })

    const handler = mocks.handlers.get('app:getKeyboardInputSourceId')!
    await expect(handler(event)).resolves.toBe(
      'com.apple.inputmethod.Kotoeri.RomajiTyping.Japanese'
    )
    expect(mocks.readKeyboardInputSourceId).not.toHaveBeenCalled()
  })

  it('falls back to defaults only when the native addon is unavailable', async () => {
    mocks.readMacKeyboardLayoutSnapshot.mockReturnValue(null)
    mocks.readKeyboardInputSourceId.mockResolvedValue('com.apple.keylayout.German\n')

    const handler = mocks.handlers.get('app:getKeyboardInputSourceId')!
    await expect(handler(event)).resolves.toBe('com.apple.keylayout.German')
    expect(mocks.readKeyboardInputSourceId).toHaveBeenCalledTimes(1)
  })
})

describe('SimulatorHardwareKeyboardSync', () => {
  function mockSimctlSuccess(): void {
    mocks.runProcess.mockImplementation(
      async ({ program, args }: { program: string; args: string[] }) => {
        if (program === 'xcrun' && args[1] === 'getenv') {
          return { code: 0, stdout: '/RuntimeRoot\n', stderr: '' }
        }
        if (program === '/usr/bin/plutil') {
          return {
            code: 0,
            stdout: JSON.stringify({ Dvorak: { KeyLayoutName: 'Dvorak' } }),
            stderr: ''
          }
        }
        if (program === 'xcrun' && args.includes('read')) {
          return { code: 0, stdout: '(\n    "en_US@sw=QWERTY;hw=Automatic"\n)\n', stderr: '' }
        }
        return { code: 0, stdout: '', stderr: '' }
      }
    )
  }

  it('syncs layout and resolves Cmd+V from the in-process snapshot without spawning defaults', async () => {
    mockSimctlSuccess()
    mocks.readMacKeyboardLayoutSnapshot.mockReturnValue({
      inputSourceId: 'com.apple.keylayout.Dvorak',
      layoutSourceId: 'com.apple.keylayout.Dvorak',
      keyCharacters: {
        KeyV: { unmodified: 'k', shifted: 'K' },
        Period: { unmodified: 'v', shifted: 'V' }
      }
    })

    const sync = new SimulatorHardwareKeyboardSync()
    await expect(sync.sync('sim-1')).resolves.toBe(true)
    await expect(sync.pasteKeyCode('sim-1')).resolves.toBe('Period')
    expect(mocks.readCurrentKeyboardLayoutSourceId).not.toHaveBeenCalled()
  })

  it('discards the paste mapping if the Mac layout changed during sync', async () => {
    mockSimctlSuccess()
    mocks.readMacKeyboardLayoutSnapshot
      .mockReturnValueOnce({
        layoutSourceId: 'com.apple.keylayout.Dvorak',
        keyCharacters: { Period: { unmodified: 'v', shifted: 'V' } }
      })
      .mockReturnValue({ layoutSourceId: 'com.apple.keylayout.ABC', keyCharacters: {} })
    const sync = new SimulatorHardwareKeyboardSync()
    await expect(sync.sync('sim-1')).resolves.toBe(true)
    await expect(sync.pasteKeyCode('sim-1')).resolves.toBe('KeyV')
  })

  it('falls back to defaults when the native snapshot is unavailable', async () => {
    mockSimctlSuccess()
    mocks.readMacKeyboardLayoutSnapshot.mockReturnValue(null)
    mocks.readCurrentKeyboardLayoutSourceId.mockResolvedValue('com.apple.keylayout.Dvorak\n')

    const sync = new SimulatorHardwareKeyboardSync()
    await expect(sync.sync('sim-2')).resolves.toBe(true)
    await expect(sync.pasteKeyCode('sim-2')).resolves.toBe('KeyV')
    expect(mocks.readCurrentKeyboardLayoutSourceId).toHaveBeenCalledTimes(1)
  })
})
