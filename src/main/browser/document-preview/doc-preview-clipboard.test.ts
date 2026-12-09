import { EventEmitter } from 'node:events'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: () => null },
  Menu: { buildFromTemplate: () => ({ popup: () => {} }) },
  clipboard: { writeText: () => {} }
}))
import {
  isDocPreviewCopyShortcut,
  setupDocPreviewClipboard,
  type DocPreviewClipboardGuest
} from './doc-preview-clipboard'

class FakeDocGuest extends EventEmitter implements DocPreviewClipboardGuest {
  destroyed = false
  selectionResult: unknown = ''

  isDestroyed(): boolean {
    return this.destroyed
  }

  async executeJavaScript(_code: string): Promise<unknown> {
    return this.selectionResult
  }
}

const flushMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('doc-preview main-process clipboard copy', () => {
  it('matches Cmd+C on macOS and Ctrl+C on non-macOS without shift/alt', () => {
    expect(
      isDocPreviewCopyShortcut(
        { type: 'keyDown', key: 'c', code: 'KeyC', meta: true, control: false, shift: false, alt: false },
        'darwin'
      )
    ).toBe(true)
    expect(
      isDocPreviewCopyShortcut(
        { type: 'keyDown', key: 'c', code: 'KeyC', meta: false, control: true, shift: false, alt: false },
        'darwin'
      )
    ).toBe(false)
    expect(
      isDocPreviewCopyShortcut(
        { type: 'keyDown', key: 'c', code: 'KeyC', meta: false, control: true, shift: false, alt: false },
        'win32'
      )
    ).toBe(true)
    expect(
      isDocPreviewCopyShortcut(
        { type: 'keyDown', key: 'с', code: 'KeyC', meta: false, control: true, shift: false, alt: false },
        'win32'
      )
    ).toBe(true)
    expect(
      isDocPreviewCopyShortcut(
        { type: 'keyDown', key: 'j', code: 'KeyC', meta: false, control: true, shift: false, alt: false },
        'win32'
      )
    ).toBe(false)
    expect(
      isDocPreviewCopyShortcut(
        { type: 'keyDown', key: 'c', code: 'KeyC', meta: true, control: false, shift: true, alt: false },
        'darwin'
      )
    ).toBe(false)
    expect(
      isDocPreviewCopyShortcut(
        { type: 'keyDown', key: 'v', code: 'KeyV', meta: true, control: false, shift: false, alt: false },
        'darwin'
      )
    ).toBe(false)
  })

  it('intercepts Cmd/Ctrl+C, writes non-empty selection to main clipboard, and leaves clipboard intact when empty', async () => {
    const guest = new FakeDocGuest()
    const copied: string[] = []
    const dispose = setupDocPreviewClipboard(
      guest,
      { isDestroyed: () => false },
      { platform: 'darwin', writeText: (text) => copied.push(text) }
    )

    guest.selectionResult = 'Copied preview text'
    let prevented = false
    guest.emit(
      'before-input-event',
      { preventDefault: () => (prevented = true) },
      { type: 'keyDown', key: 'c', meta: true, control: false, shift: false, alt: false }
    )
    expect(prevented).toBe(true)
    await flushMicrotasks()
    expect(copied).toEqual(['Copied preview text'])

    // Empty selection must not overwrite the existing clipboard.
    guest.selectionResult = ''
    guest.emit(
      'before-input-event',
      { preventDefault: () => {} },
      { type: 'keyDown', key: 'c', meta: true, control: false, shift: false, alt: false }
    )
    await flushMicrotasks()
    expect(copied).toEqual(['Copied preview text'])

    // Non-copy chords pass through untouched.
    let otherPrevented = false
    guest.emit(
      'before-input-event',
      { preventDefault: () => (otherPrevented = true) },
      { type: 'keyDown', key: 'f', meta: true, control: false, shift: false, alt: false }
    )
    expect(otherPrevented).toBe(false)

    dispose()
  })

  it('builds a Copy context menu that writes selected text via main-process clipboard', () => {
    const guest = new FakeDocGuest()
    const copied: string[] = []
    let lastMenu: Electron.MenuItemConstructorOptions[] = []
    const dispose = setupDocPreviewClipboard(
      guest,
      { isDestroyed: () => false },
      {
        writeText: (text) => copied.push(text),
        popupContextMenu: (template) => {
          lastMenu = template
        }
      }
    )

    guest.emit('context-menu', {}, { selectionText: '' })
    expect(lastMenu).toHaveLength(1)
    expect(lastMenu[0]?.enabled).toBe(false)

    guest.emit('context-menu', {}, { selectionText: 'Right-click copied text' })
    expect(lastMenu).toHaveLength(1)
    expect(lastMenu[0]?.enabled).toBe(true)
    lastMenu[0]?.click?.({} as Electron.MenuItem, undefined, {} as Electron.KeyboardEvent)
    expect(copied).toEqual(['Right-click copied text'])

    dispose()
  })

  it('does not read or copy selected text from focused password inputs', async () => {
    class FakeInput {
      type = 'password'
      value = 's3cr3t'
      selectionStart = 0
      selectionEnd = 6
    }
    class FakeTextarea {}

    const active = new FakeInput()
    const guest = new FakeDocGuest()
    let evaluatedSelection: unknown = 'uninitialized'
    guest.executeJavaScript = async (code: string) => {
      evaluatedSelection = runInNewContext(code, {
        HTMLInputElement: FakeInput,
        HTMLTextAreaElement: FakeTextarea,
        document: { activeElement: active },
        window: { getSelection: () => ({ toString: () => 'fallback-selection' }) }
      })
      return evaluatedSelection
    }
    const copied: string[] = []
    const dispose = setupDocPreviewClipboard(
      guest,
      { isDestroyed: () => false },
      { platform: 'darwin', writeText: (text) => copied.push(text) }
    )

    guest.emit(
      'before-input-event',
      { preventDefault: () => {} },
      { type: 'keyDown', key: 'c', code: 'KeyC', meta: true, control: false, shift: false, alt: false }
    )
    await flushMicrotasks()
    expect(evaluatedSelection).toBe('')
    expect(copied).toEqual([])
    dispose()
  })
})
