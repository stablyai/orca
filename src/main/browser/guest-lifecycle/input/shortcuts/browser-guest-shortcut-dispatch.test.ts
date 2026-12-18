import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { forwardGuestShortcutInput } from './browser-guest-shortcut-dispatch'
import { setupGuestShortcutForwarding } from './browser-guest-shortcut-forwarding'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import type { KeybindingOverrides } from '../../../../../shared/keybindings/types'

const mod = process.platform === 'darwin'
// Split focus ships unbound; these tests opt in the way a user would in Settings.
const splitFocusBindings: KeybindingOverrides = {
  'tab.focusLeftSplit': ['Ctrl+Shift+ArrowLeft'],
  'tab.focusRightSplit': ['Ctrl+Shift+ArrowRight']
}

function makeModLInput(): {
  type: 'keyDown'
  key: string
  code: string
  meta: boolean
  control: boolean
  alt: boolean
  shift: boolean
} {
  return {
    type: 'keyDown',
    key: 'l',
    code: 'KeyL',
    meta: mod,
    control: !mod,
    alt: false,
    shift: false
  }
}

describe('forwardGuestShortcutInput address bar focus handoff', () => {
  it('transfers WebContents focus to the host renderer before sending ui:focusBrowserAddressBar', () => {
    const events: string[] = []
    let prevented = false
    const renderer = {
      focus: () => {
        events.push('renderer.focus')
      },
      send: (channel: string, payload?: unknown) => {
        events.push(`send:${channel}:${JSON.stringify(payload)}`)
      }
    }
    const event = {
      preventDefault: () => {
        prevented = true
      }
    }

    const handled = forwardGuestShortcutInput(
      {
        browserTabId: 'page-42',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only focus() and send() are used on the resolved host WebContents.
        resolveRenderer: () => renderer as unknown as Electron.WebContents,
        forwardBrowserPageZoom: () => {}
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only preventDefault() is invoked on the before-input-event object.
      event as unknown as Electron.Event,
      makeModLInput()
    )

    expect(handled).toBe(true)
    expect(prevented).toBe(true)
    expect(events).toEqual([
      'renderer.focus',
      'send:ui:focusBrowserAddressBar:{"browserPageId":"page-42"}'
    ])
  })

  it('routes Mod+L on non-browser plugin frames to toggleRightSidebar without focusing the address bar', () => {
    const events: string[] = []
    const renderer = {
      focus: () => {
        events.push('renderer.focus')
      },
      send: (channel: string) => {
        events.push(`send:${channel}`)
      }
    }
    const event = { preventDefault: () => {} }

    const handled = forwardGuestShortcutInput(
      {
        browserTabId: 'plugin-1',
        browserPage: false,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only focus() and send() are used on the resolved host WebContents.
        resolveRenderer: () => renderer as unknown as Electron.WebContents,
        forwardBrowserPageZoom: () => {}
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only preventDefault() is invoked on the before-input-event object.
      event as unknown as Electron.Event,
      makeModLInput()
    )

    expect(handled).toBe(true)
    expect(events).toEqual(['send:ui:toggleRightSidebar'])
  })
})

describe('forwardGuestShortcutInput tab close', () => {
  it.each(['wt-normal', FLOATING_TERMINAL_WORKTREE_ID])(
    'sends the shared close command for a page in %s',
    (worktreeId) => {
      const sent: unknown[] = []
      const renderer = { send: (...args: unknown[]) => sent.push(args) }
      forwardGuestShortcutInput(
        {
          browserTabId: 'page-7',
          browserPage: true,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only send() is used on the resolved host WebContents.
          resolveRenderer: () => renderer as unknown as Electron.WebContents,
          resolveWorktreeId: () => worktreeId,
          forwardBrowserPageZoom: () => {}
        },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only preventDefault() is invoked on the before-input-event object.
        { preventDefault: () => {} } as unknown as Electron.Event,
        { ...makeModLInput(), key: 'w', code: 'KeyW' }
      )
      expect(sent).toEqual([['ui:closeActiveTab', { sourceId: 'page-7' }]])
    }
  )
})

describe('forwardGuestShortcutInput worktree navigation', () => {
  function forward(
    input: { key: string; code: string; shift: boolean; isAutoRepeat?: boolean },
    keybindings: KeybindingOverrides
  ): { handled: boolean; sent: string[] } {
    const sent: string[] = []
    const renderer = { send: (channel: string) => sent.push(channel) }
    const handled = forwardGuestShortcutInput(
      {
        browserTabId: 'page-1',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only send() is used on the resolved host WebContents.
        resolveRenderer: () => renderer as unknown as Electron.WebContents,
        getKeybindings: () => keybindings,
        forwardBrowserPageZoom: () => {}
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only preventDefault() is invoked on the before-input-event object.
      { preventDefault: () => {} } as unknown as Electron.Event,
      { type: 'keyDown', meta: mod, control: !mod, alt: false, ...input }
    )
    return { handled, sent }
  }

  it('hands a rebound chord from a focused page to Orca, even from a page text field', () => {
    const keybindings = { 'worktree.navigateUp': ['Mod+Shift+K'] }
    expect(forward({ key: 'K', code: 'KeyK', shift: true }, keybindings)).toEqual({
      handled: true,
      sent: ['ui:browserPageTabShortcut']
    })
    // A held chord acts once, like a tab chord.
    expect(
      forward({ key: 'K', code: 'KeyK', shift: true, isAutoRepeat: true }, keybindings)
    ).toEqual({ handled: true, sent: [] })
  })

  it('transfers WebContents focus and includes sourceBrowserPageId when forwarding eligible split-group focus chords', () => {
    const events: unknown[] = []
    let prevented = false
    const renderer = {
      focus: () => events.push('focus'),
      send: (channel: string, payload?: unknown) => events.push([channel, payload])
    }
    const input = {
      type: 'keyDown' as const,
      key: 'ArrowRight',
      code: 'ArrowRight',
      meta: false,
      control: true,
      alt: false,
      shift: true
    }

    const handled = forwardGuestShortcutInput(
      {
        browserTabId: 'page-9',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only focus() and send() are used on the resolved host WebContents.
        resolveRenderer: () => renderer as unknown as Electron.WebContents,
        getKeybindings: () => splitFocusBindings,
        getSplitFocusEligibility: () => ({
          hasHorizontalSplit: true,
          canFocusLeft: false,
          canFocusRight: true
        }),
        forwardBrowserPageZoom: () => {}
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only preventDefault() is invoked on the before-input-event object.
      { preventDefault: () => (prevented = true) } as unknown as Electron.Event,
      input
    )

    expect(handled).toBe(true)
    expect(prevented).toBe(true)
    expect(events).toEqual([
      'focus',
      [
        'ui:browserPageTabShortcut',
        {
          key: 'ArrowRight',
          code: 'ArrowRight',
          alt: false,
          meta: false,
          control: true,
          shift: true,
          doubleTapModifier: undefined,
          sourceBrowserPageId: 'page-9'
        }
      ]
    ])
  })

  it('forwards split-group focus from a document preview as its bound page', () => {
    const sent: unknown[] = []
    let prevented = false
    const renderer = {
      focus: () => {},
      send: (channel: string, payload?: unknown) => sent.push([channel, payload])
    }
    const handled = forwardGuestShortcutInput(
      {
        browserTabId: 'workspace-doc:17',
        browserPage: false,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only focus() and send() are used on the resolved host WebContents.
        resolveRenderer: () => renderer as unknown as Electron.WebContents,
        getKeybindings: () => splitFocusBindings,
        getSplitFocusEligibility: () => ({
          hasHorizontalSplit: true,
          canFocusLeft: true,
          canFocusRight: false
        }),
        splitFocusSourcePageId: () => 'doc-page-3',
        forwardBrowserPageZoom: () => {}
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only preventDefault() is invoked on the before-input-event object.
      { preventDefault: () => (prevented = true) } as unknown as Electron.Event,
      {
        type: 'keyDown',
        key: 'ArrowLeft',
        code: 'ArrowLeft',
        meta: false,
        control: true,
        alt: false,
        shift: true
      }
    )

    expect(handled).toBe(true)
    expect(prevented).toBe(true)
    expect(sent).toEqual([
      [
        'ui:browserPageTabShortcut',
        {
          key: 'ArrowLeft',
          code: 'ArrowLeft',
          alt: false,
          meta: false,
          control: true,
          shift: true,
          doubleTapModifier: undefined,
          sourceBrowserPageId: 'doc-page-3'
        }
      ]
    ])
  })

  it('leaves split-group focus chords (and autorepeats) with the browser when there is no horizontal split', () => {
    const events: unknown[] = []
    let prevented = false
    const renderer = {
      focus: () => events.push('focus'),
      send: (channel: string, payload?: unknown) => events.push([channel, payload])
    }
    const baseInput = {
      type: 'keyDown' as const,
      key: 'ArrowRight',
      code: 'ArrowRight',
      meta: false,
      control: true,
      alt: false,
      shift: true
    }

    for (const isAutoRepeat of [false, true]) {
      prevented = false
      const handled = forwardGuestShortcutInput(
        {
          browserTabId: 'page-single',
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only focus() and send() are used on the resolved host WebContents.
          resolveRenderer: () => renderer as unknown as Electron.WebContents,
          getKeybindings: () => splitFocusBindings,
          getSplitFocusEligibility: () => ({
            hasHorizontalSplit: false,
            canFocusLeft: false,
            canFocusRight: false
          }),
          forwardBrowserPageZoom: () => {}
        },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only preventDefault() is invoked on the before-input-event object.
        { preventDefault: () => (prevented = true) } as unknown as Electron.Event,
        { ...baseInput, isAutoRepeat }
      )
      expect(handled).toBe(false)
      expect(prevented).toBe(false)
    }
    expect(events).toEqual([])
  })

  it('claims outward edge-stop split chords without transferring WebContents focus off the browser guest', () => {
    const events: unknown[] = []
    let prevented = false
    const renderer = {
      focus: () => events.push('focus'),
      send: (channel: string, payload?: unknown) => events.push([channel, payload])
    }
    const input = {
      type: 'keyDown' as const,
      key: 'ArrowRight',
      code: 'ArrowRight',
      meta: false,
      control: true,
      alt: false,
      shift: true
    }

    const handled = forwardGuestShortcutInput(
      {
        browserTabId: 'page-rightmost',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only focus() and send() are used on the resolved host WebContents.
        resolveRenderer: () => renderer as unknown as Electron.WebContents,
        getKeybindings: () => splitFocusBindings,
        getSplitFocusEligibility: () => ({
          hasHorizontalSplit: true,
          canFocusLeft: true,
          canFocusRight: false
        }),
        forwardBrowserPageZoom: () => {}
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only preventDefault() is invoked on the before-input-event object.
      { preventDefault: () => (prevented = true) } as unknown as Electron.Event,
      input
    )

    expect(handled).toBe(true)
    expect(prevented).toBe(true)
    expect(events).toEqual([])
  })
})

describe('setupGuestShortcutForwarding pageZoomId for non-browser-page guests', () => {
  function setup(options: { pageZoomId?: () => string | null }): {
    guest: EventEmitter
    sent: unknown[][]
    dispose: () => void
  } {
    const guest = new EventEmitter()
    const sent: unknown[][] = []
    const renderer = { send: (...args: unknown[]) => sent.push(args) }
    const dispose = setupGuestShortcutForwarding({
      browserTabId: 'workspace-doc:9',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only event registration methods are used on the guest WebContents.
      guest: guest as unknown as Electron.WebContents,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only send() is used on the resolved host WebContents.
      resolveRenderer: () => renderer as unknown as Electron.WebContents,
      browserPage: false,
      ...options
    })
    return { guest, sent, dispose }
  }

  function emitKey(guest: EventEmitter, key: string, code: string): boolean {
    let prevented = false
    guest.emit(
      'before-input-event',
      { preventDefault: () => (prevented = true) },
      { type: 'keyDown', key, code, meta: mod, control: !mod, alt: false, shift: false }
    )
    return prevented
  }

  it('forwards zoom chords and zoom-changed to ui:zoomBrowserPage while keeping non-zoom browser chords on the document', () => {
    let boundId: string | null = 'doc-page-1'
    const { guest, sent, dispose } = setup({ pageZoomId: () => boundId })

    expect(emitKey(guest, '=', 'Equal')).toBe(true)
    expect(emitKey(guest, '-', 'Minus')).toBe(true)
    expect(emitKey(guest, '0', 'Digit0')).toBe(true)
    let zoomChangedPrevented = false
    guest.emit('zoom-changed', { preventDefault: () => (zoomChangedPrevented = true) }, 'in')
    expect(zoomChangedPrevented).toBe(true)

    // Non-zoom browser chords stay with the document (#41066).
    expect(emitKey(guest, 'r', 'KeyR')).toBe(false)

    // Unbound guest skips sending instead of falling back to browserTabId.
    boundId = null
    expect(emitKey(guest, '=', 'Equal')).toBe(true)

    expect(sent).toEqual([
      ['ui:zoomBrowserPage', { browserPageId: 'doc-page-1', direction: 'in' }],
      ['ui:zoomBrowserPage', { browserPageId: 'doc-page-1', direction: 'out' }],
      ['ui:zoomBrowserPage', { browserPageId: 'doc-page-1', direction: 'reset' }],
      ['ui:zoomBrowserPage', { browserPageId: 'doc-page-1', direction: 'in' }]
    ])
    dispose()
  })

  it('keeps plugin frames without pageZoomId on terminal:zoom and ignores zoom-changed', () => {
    const { guest, sent, dispose } = setup({})

    expect(emitKey(guest, '=', 'Equal')).toBe(true)
    let zoomChangedPrevented = false
    guest.emit('zoom-changed', { preventDefault: () => (zoomChangedPrevented = true) }, 'in')
    expect(zoomChangedPrevented).toBe(false)
    expect(sent).toEqual([['terminal:zoom', 'in']])
    dispose()
  })
})
