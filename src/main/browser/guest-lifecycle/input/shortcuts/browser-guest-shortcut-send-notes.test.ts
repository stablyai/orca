import { describe, expect, it } from 'vitest'
import { forwardGuestShortcutInput } from './browser-guest-shortcut-dispatch'

const mod = process.platform === 'darwin'

describe('forwardGuestShortcutInput send notes shortcut', () => {
  it.each([true, false])('forwards the notes shortcut only for workspace guests (%s)', (owned) => {
    const sent: { channel: string; payload: unknown }[] = []
    let prevented = false
    const renderer = {
      focus: () => {},
      send: (channel: string, payload?: unknown) => {
        sent.push({ channel, payload })
      }
    }
    const event = {
      preventDefault: () => {
        prevented = true
      }
    }

    forwardGuestShortcutInput(
      {
        browserTabId: 'page-1',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only focus() and send() are used on the resolved host WebContents.
        resolveRenderer: () => renderer as unknown as Electron.WebContents,
        resolveWorkspaceId: () => (owned ? 'workspace-1' : null),
        getKeybindings: () => ({ 'sourceControl.sendReviewNotes': ['Mod+Alt+Shift+9'] }),
        forwardBrowserPageZoom: () => {}
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only preventDefault() is invoked on the before-input-event object.
      event as unknown as Electron.Event,
      {
        type: 'keyDown',
        key: '9',
        code: 'Digit9',
        meta: mod,
        control: !mod,
        alt: true,
        shift: true
      }
    )

    if (owned) {
      expect(prevented).toBe(true)
      expect(sent).toEqual([
        {
          channel: 'ui:browserPageTabShortcut',
          payload: expect.objectContaining({ browserPageId: 'page-1', code: 'Digit9' })
        }
      ])
    } else {
      expect(prevented).toBe(false)
      expect(sent).toEqual([])
    }
  })
})
