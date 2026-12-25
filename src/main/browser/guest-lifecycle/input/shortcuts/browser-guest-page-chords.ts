import type { BrowserFindTarget } from '../../../../../shared/browser/guest-lifecycle/browser-find-source'
import { keybindingMatchesAction } from '../../../../../shared/keybindings/matching'
import type { KeybindingOverrides } from '../../../../../shared/keybindings/types'
import type { WindowShortcutInput } from '../../../../../shared/keybindings/window-shortcut-policy'

type SendPageChord = (
  renderer: Electron.WebContents,
  browserPageId: string,
  workspaceId: () => string | undefined
) => void

/** What each of a page's own chords asks of Orca, in precedence order: the first match wins. */
const BROWSER_PAGE_CHORDS = {
  'browser.focusAddressBar': (renderer, browserPageId) => {
    // Transfer WebContents focus off the guest before the renderer focuses the address bar input.
    if (typeof renderer.focus === 'function') {
      renderer.focus()
    }
    renderer.send('ui:focusBrowserAddressBar', { browserPageId })
  },
  'browser.showHistory': (renderer, browserPageId) =>
    renderer.send('ui:showBrowserHistory', { browserPageId }),
  // The renderer owns the parked webview, so both reloads run there.
  'browser.hardReload': (renderer, browserPageId) =>
    renderer.send('ui:hardReloadBrowserPage', { browserPageId }),
  'browser.reload': (renderer, browserPageId) =>
    renderer.send('ui:reloadBrowserPage', { browserPageId }),
  'browser.find': (renderer, browserPageId, workspaceId) => {
    // Target the owning split; client-hosted guests can receive Find without a workspace ID.
    const target: BrowserFindTarget = { browserPageId, browserWorkspaceId: workspaceId() }
    renderer.send('ui:findInBrowserPage', target)
  },
  'browser.annotateElement': (renderer, browserPageId) =>
    renderer.send('browser:grabModeToggle', browserPageId, 'annotate'),
  // macOS side-button remaps can arrive as history keys instead of mouse events.
  'browser.back': (renderer, browserPageId) =>
    renderer.send('ui:browserHistoryNavigate', { browserPageId, direction: 'back' }),
  'browser.forward': (renderer, browserPageId) =>
    renderer.send('ui:browserHistoryNavigate', { browserPageId, direction: 'forward' })
} satisfies Record<string, SendPageChord>

export type BrowserPageChord = keyof typeof BROWSER_PAGE_CHORDS

const BROWSER_PAGE_CHORD_IDS = Object.keys(BROWSER_PAGE_CHORDS) as BrowserPageChord[]

export function matchBrowserPageChord(
  input: WindowShortcutInput,
  keybindings: KeybindingOverrides | undefined,
  hasWorkspace: () => boolean
): BrowserPageChord | null {
  return (
    BROWSER_PAGE_CHORD_IDS.find(
      (id) =>
        keybindingMatchesAction(id, input, process.platform, keybindings) &&
        // Client-hosted panes have no workspace or annotation listener; leave the chord to the page.
        (id !== 'browser.annotateElement' || hasWorkspace())
    ) ?? null
  )
}

export function sendBrowserPageChord(
  chord: BrowserPageChord,
  ...target: Parameters<SendPageChord>
): void {
  const send: SendPageChord = BROWSER_PAGE_CHORDS[chord]
  send(...target)
}
