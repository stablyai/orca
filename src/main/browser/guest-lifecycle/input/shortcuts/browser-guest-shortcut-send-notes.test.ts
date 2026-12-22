import { runInNewContext } from 'node:vm'
import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { forwardGuestShortcutInput } from './browser-guest-shortcut-dispatch'
import type { GuestShortcutInput } from './browser-guest-shortcut-dispatch'
import { setupGuestShortcutForwarding } from './browser-guest-shortcut-forwarding'

const mod = process.platform === 'darwin'
const notesInput: GuestShortcutInput = {
  type: 'keyDown',
  key: '9',
  code: 'Digit9',
  meta: mod,
  control: !mod,
  alt: true,
  shift: true
}

function sendNotes(options: {
  editable?: boolean
  owned?: boolean
  bindings?: string[]
  input?: GuestShortcutInput
}) {
  const {
    editable = false,
    owned = true,
    bindings = ['Mod+Alt+Shift+9'],
    input = notesInput
  } = options
  const send = vi.fn()
  const preventDefault = vi.fn()
  const hasEditableFocus = vi.fn(() => Promise.resolve(editable))
  const handled = forwardGuestShortcutInput(
    {
      browserTabId: 'page-1',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only focus() and send() are used on the resolved host WebContents.
      resolveRenderer: () => ({ focus: () => {}, send }) as unknown as Electron.WebContents,
      resolveWorkspaceId: () => (owned ? 'workspace-1' : null),
      getKeybindings: () => ({ 'sourceControl.sendReviewNotes': bindings }),
      hasEditableFocus,
      forwardBrowserPageZoom: () => {}
    },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only preventDefault() is invoked on the before-input-event object.
    { preventDefault } as unknown as Electron.Event,
    input
  )
  return { handled, send, preventDefault, hasEditableFocus }
}

describe('forwardGuestShortcutInput send notes shortcut', () => {
  it('opens from a non-editable workspace guest and leaves the key with the page', async () => {
    const { handled, send, preventDefault } = sendNotes({})
    expect(handled).toBe(false)
    expect(preventDefault).not.toHaveBeenCalled()
    await vi.waitFor(() =>
      expect(send).toHaveBeenCalledWith(
        'ui:browserPageTabShortcut',
        expect.objectContaining({ browserPageId: 'page-1', code: 'Digit9' })
      )
    )
  })

  it('leaves the key with the page for an editable focus', async () => {
    const { send, preventDefault, hasEditableFocus } = sendNotes({ editable: true })
    expect(preventDefault).not.toHaveBeenCalled()
    expect(hasEditableFocus).toHaveBeenCalledOnce()
    await new Promise((resolve) => setImmediate(resolve))
    expect(send).not.toHaveBeenCalled()
  })

  it('ignores guests outside a workspace and key repeats', () => {
    const unowned = sendNotes({ owned: false })
    expect(unowned.hasEditableFocus).not.toHaveBeenCalled()
    expect(unowned.send).not.toHaveBeenCalled()
    const repeated = sendNotes({ input: { ...notesInput, isAutoRepeat: true } })
    expect(repeated.preventDefault).not.toHaveBeenCalled()
    expect(repeated.hasEditableFocus).not.toHaveBeenCalled()
  })
})

describe('setupGuestShortcutForwarding send notes shortcut', () => {
  function setup(bindings: string[], runScript: (script: string) => Promise<unknown>) {
    const guest = Object.assign(new EventEmitter(), {
      executeJavaScriptInIsolatedWorld: vi.fn((_world: number, [source]: { code: string }[]) =>
        runScript(source.code)
      )
    })
    const send = vi.fn()
    const dispose = setupGuestShortcutForwarding({
      browserTabId: 'page-1',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only event registration and executeJavaScriptInIsolatedWorld() are used on the guest WebContents.
      guest: guest as unknown as Electron.WebContents,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only focus() and send() are used on the resolved host WebContents.
      resolveRenderer: () => ({ focus: () => {}, send }) as unknown as Electron.WebContents,
      resolveWorkspaceId: () => 'workspace-1',
      getKeybindings: () => ({ 'sourceControl.sendReviewNotes': bindings })
    })
    return { guest, send, dispose }
  }

  it.each([
    ['custom host', { localName: 'note-field', shadowRoot: null }, false],
    ['standard host', { localName: 'div', shadowRoot: null }, false],
    [
      'open root',
      {
        localName: 'note-field',
        shadowRoot: { activeElement: { localName: 'input', tagName: 'INPUT' } }
      },
      false
    ],
    ['button', { localName: 'button', tagName: 'BUTTON' }, true],
    ['page', { localName: 'body', matches: () => false }, true]
  ] as const)(
    'checks guest focus before forwarding from a %s',
    async (_, activeElement, forwards) => {
      const { guest, send, dispose } = setup(['Mod+Alt+Shift+9'], async (script) =>
        runInNewContext(script, { document: { activeElement } })
      )
      try {
        guest.emit('before-input-event', { preventDefault: vi.fn() }, notesInput)
        await new Promise((resolve) => setImmediate(resolve))
        expect(send).toHaveBeenCalledTimes(forwards ? 1 : 0)
      } finally {
        dispose()
      }
    }
  )

  it.each(['blur', 'dispose'] as const)(
    'drops a pending shortcut after the guest gets a %s',
    async (end) => {
      let resolveFocus = (_editable: boolean): void => {}
      const { guest, send, dispose } = setup(
        ['Mod+Alt+Shift+9'],
        () => new Promise((resolve) => (resolveFocus = resolve))
      )
      guest.emit('before-input-event', { preventDefault: vi.fn() }, notesInput)
      if (end === 'blur') {
        guest.emit('blur')
      } else {
        dispose()
      }
      resolveFocus(false)
      await new Promise((resolve) => setImmediate(resolve))
      expect(send).not.toHaveBeenCalled()
      dispose()
    }
  )

  it('leaves the key with the page when the focus check fails', async () => {
    const { guest, send, dispose } = setup(['Mod+Alt+Shift+9'], () =>
      Promise.reject(new Error('guest destroyed'))
    )
    const preventDefault = vi.fn()
    guest.emit('before-input-event', { preventDefault }, notesInput)
    expect(preventDefault).not.toHaveBeenCalled()
    expect(guest.executeJavaScriptInIsolatedWorld).toHaveBeenCalledOnce()
    await new Promise((resolve) => setImmediate(resolve))
    expect(send).not.toHaveBeenCalled()
    dispose()
  })

  it('forwards a double-tap binding with its modifier and page ID', async () => {
    const { guest, send, dispose } = setup(['DoubleTap+Shift'], () => Promise.resolve(false))
    const shift = { key: 'Shift', code: 'ShiftLeft', alt: false, meta: false, control: false }
    for (const type of ['keyDown', 'keyUp', 'keyDown'] as const) {
      guest.emit(
        'before-input-event',
        { preventDefault: () => {} },
        {
          ...shift,
          type,
          shift: type === 'keyDown'
        }
      )
    }
    await vi.waitFor(() =>
      expect(send).toHaveBeenCalledWith(
        'ui:browserPageTabShortcut',
        expect.objectContaining({ browserPageId: 'page-1', doubleTapModifier: 'Shift' })
      )
    )
    dispose()
  })
})
