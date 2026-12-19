import { BrowserWindow } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VoiceSettings } from '../../../shared/speech/speech-types'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import type { MainWindowFocusLifecycle } from './main-window-focus-lifecycle'
import { installMainWindowShortcutRouting } from './main-window-shortcut-routing'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  class FakeWebContents extends EventEmitter {
    send = vi.fn()
  }
  class FakeBrowserWindow extends EventEmitter {
    webContents = new FakeWebContents()
  }
  return { app: { isPackaged: true }, BrowserWindow: FakeBrowserWindow }
})

const originalPlatform = process.platform

function createFocus(markdownEditorFocused = false): MainWindowFocusLifecycle {
  return {
    dispose: () => {},
    isFloatingPanelFocused: () => false,
    isFloatingTerminalInputFocused: () => false,
    isMarkdownEditorFocused: () => markdownEditorFocused,
    isRendererProcessGone: () => false,
    isShortcutRecorderFocused: () => false,
    isTerminalInputFocused: () => false,
    notifySystemResume: () => {}
  }
}

function createNativeSettings(
  voice: Pick<VoiceSettings, 'enabled' | 'dictationMode' | 'dictationHoldToRecord'>
): NativeSettingsProjection {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: installMainWindowShortcutRouting only calls getSettings().
  return {
    getSettings: () => ({ voice })
  } as unknown as NativeSettingsProjection
}

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
})

afterEach(() => {
  vi.useRealTimers()
  Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
})

function pressCtrlK(key: string, markdownEditorFocused: boolean) {
  const mainWindow = new BrowserWindow()
  installMainWindowShortcutRouting({
    focus: createFocus(markdownEditorFocused),
    mainWindow,
    nativeSettings: null
  })
  const preventDefault = vi.fn()
  mainWindow.webContents.emit(
    'before-input-event',
    { preventDefault },
    { type: 'keyDown', key, code: 'KeyK', control: true, meta: false, alt: false, shift: false }
  )
  return { preventDefault, send: vi.mocked(mainWindow.webContents.send) }
}

it('leaves Ctrl+K on a non-Latin layout to the focused Markdown editor', () => {
  const { preventDefault, send } = pressCtrlK('л', true)
  expect(preventDefault).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
})

it('still opens the palette on Ctrl+K outside a Markdown editor', () => {
  const { preventDefault, send } = pressCtrlK('л', false)
  expect(preventDefault).toHaveBeenCalled()
  expect(send).toHaveBeenCalledWith('ui:toggleWorktreePalette')
})

describe('dictation double-tap hold routing', () => {
  function setupMac(
    voice: Pick<VoiceSettings, 'enabled' | 'dictationMode' | 'dictationHoldToRecord'>
  ) {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    const mainWindow = new BrowserWindow()
    installMainWindowShortcutRouting({
      focus: createFocus(),
      mainWindow,
      nativeSettings: createNativeSettings(voice),
      opts: {
        getKeybindings: () => ({ 'voice.dictation': ['Mod+E', 'DoubleTap+Mod'] })
      }
    })
    const emitInput = (input: Record<string, unknown>) => {
      const preventDefault = vi.fn()
      mainWindow.webContents.emit('before-input-event', { preventDefault }, input)
      return preventDefault
    }
    const metaDown = () =>
      emitInput({
        type: 'keyDown',
        key: 'Meta',
        code: 'MetaLeft',
        meta: true,
        control: false,
        alt: false,
        shift: false
      })
    const metaUp = () =>
      emitInput({
        type: 'keyUp',
        key: 'Meta',
        code: 'MetaLeft',
        meta: false,
        control: false,
        alt: false,
        shift: false
      })
    return { emitInput, metaDown, metaUp, send: vi.mocked(mainWindow.webContents.send) }
  }

  it.each([
    {
      label: 'Hold',
      voice: { enabled: true, dictationMode: 'hold' as const, dictationHoldToRecord: false }
    },
    {
      label: 'Auto',
      voice: { enabled: true, dictationMode: 'toggle' as const, dictationHoldToRecord: true }
    }
  ])(
    'sends ui:dictationHoldStart without preventDefault on double-tap Cmd in $label mode',
    ({ voice }) => {
      const { metaDown, metaUp, send } = setupMac(voice)
      expect(metaDown()).not.toHaveBeenCalled()
      vi.advanceTimersByTime(40)
      expect(metaUp()).not.toHaveBeenCalled()
      vi.advanceTimersByTime(60)
      const secondPrevent = metaDown()

      expect(secondPrevent).not.toHaveBeenCalled()
      expect(send).toHaveBeenCalledWith('ui:dictationHoldStart', { modifier: 'Cmd' })
      expect(send).not.toHaveBeenCalledWith('ui:dictationKeyDown')
    }
  )

  it('prevents keydown and sends ui:dictationKeyDown on double-tap Cmd in Toggle mode', () => {
    const { metaDown, metaUp, send } = setupMac({
      enabled: true,
      dictationMode: 'toggle',
      dictationHoldToRecord: false
    })
    metaDown()
    vi.advanceTimersByTime(40)
    metaUp()
    vi.advanceTimersByTime(60)
    const secondPrevent = metaDown()

    expect(secondPrevent).toHaveBeenCalled()
    expect(send).toHaveBeenCalledWith('ui:dictationKeyDown')
    expect(send).not.toHaveBeenCalledWith('ui:dictationHoldStart', expect.anything())
  })

  it('does not trigger dictation when Cmd+1 is followed by Cmd within 300ms', () => {
    const { emitInput, metaDown, metaUp, send } = setupMac({
      enabled: true,
      dictationMode: 'toggle',
      dictationHoldToRecord: true
    })
    metaDown()
    vi.advanceTimersByTime(20)
    const chordPrevent = emitInput({
      type: 'keyDown',
      key: '1',
      code: 'Digit1',
      meta: true,
      control: false,
      alt: false,
      shift: false
    })
    expect(chordPrevent).toHaveBeenCalled()
    vi.advanceTimersByTime(20)
    metaUp()
    vi.advanceTimersByTime(80)
    metaDown()

    expect(send).not.toHaveBeenCalledWith('ui:dictationHoldStart', expect.anything())
    expect(send).not.toHaveBeenCalledWith('ui:dictationKeyDown')
  })

  it('does not trigger dictation when Cmd+V is followed by Cmd within 300ms on macOS', () => {
    const { emitInput, metaDown, metaUp, send } = setupMac({
      enabled: true,
      dictationMode: 'toggle',
      dictationHoldToRecord: true
    })
    metaDown()
    vi.advanceTimersByTime(20)
    const pastePrevent = emitInput({
      type: 'keyDown',
      key: 'v',
      code: 'KeyV',
      meta: true,
      control: false,
      alt: false,
      shift: false
    })
    expect(pastePrevent).toHaveBeenCalled()
    vi.advanceTimersByTime(20)
    metaUp()
    vi.advanceTimersByTime(80)
    metaDown()

    expect(send).not.toHaveBeenCalledWith('ui:dictationHoldStart', expect.anything())
    expect(send).not.toHaveBeenCalledWith('ui:dictationKeyDown')
  })
})
