import { describe, expect, it } from 'vitest'
import { forwardGuestShortcutInput } from './browser-guest-shortcut-dispatch'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import type { KeybindingOverrides } from '../../../../../shared/keybindings/types'

const mod = process.platform === 'darwin'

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
})
