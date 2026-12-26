import type { BrowserFindTarget } from '../../../../../shared/browser/guest-lifecycle/browser-find-source'
import { keybindingMatchesAction } from '../../../../../shared/keybindings/matching'
import type {
  KeybindingActionId,
  KeybindingOverrides
} from '../../../../../shared/keybindings/types'
import { keybindingMatchesInput } from '#shared/keybindings/matching-input'
import { shortcutProducesText } from '#shared/keybindings/text-input-shortcut-policy'
import type { WindowShortcutInput } from '../../../../../shared/keybindings/window-shortcut-policy'

export type BrowserPageChord = {
  id: KeybindingActionId
  /** Asks Orca to act on the page the chord was pressed in. */
  send: (
    renderer: Electron.WebContents,
    browserPageId: string,
    workspaceId: () => string | undefined
  ) => void
}

/** The chords a page answers itself, in precedence order: the first match wins. */
const BROWSER_PAGE_CHORDS: readonly BrowserPageChord[] = [
  {
    id: 'browser.focusAddressBar',
    send: (renderer, browserPageId) => {
      // Transfer WebContents focus off the guest before the renderer focuses the address bar input.
      if (typeof renderer.focus === 'function') {
        renderer.focus()
      }
      renderer.send('ui:focusBrowserAddressBar', { browserPageId })
    }
  },
  {
    id: 'browser.copyPageUrl',
    send: (renderer, browserPageId) => renderer.send('ui:copyBrowserPageUrl', { browserPageId })
  },
  {
    id: 'browser.showHistory',
    send: (renderer, browserPageId) => renderer.send('ui:showBrowserHistory', { browserPageId })
  },
  // The renderer owns the parked webview, so both reloads run there.
  {
    id: 'browser.hardReload',
    send: (renderer, browserPageId) => renderer.send('ui:hardReloadBrowserPage', { browserPageId })
  },
  {
    id: 'browser.reload',
    send: (renderer, browserPageId) => renderer.send('ui:reloadBrowserPage', { browserPageId })
  },
  {
    id: 'browser.find',
    send: (renderer, browserPageId, workspaceId) => {
      // Target the owning split; client-hosted guests can receive Find without a workspace ID.
      const target: BrowserFindTarget = { browserPageId, browserWorkspaceId: workspaceId() }
      renderer.send('ui:findInBrowserPage', target)
    }
  },
  {
    id: 'browser.annotateElement',
    send: (renderer, browserPageId) =>
      renderer.send('browser:grabModeToggle', browserPageId, 'annotate')
  },
  // macOS side-button remaps can arrive as history keys instead of mouse events.
  {
    id: 'browser.back',
    send: (renderer, browserPageId) =>
      renderer.send('ui:browserHistoryNavigate', { browserPageId, direction: 'back' })
  },
  {
    id: 'browser.forward',
    send: (renderer, browserPageId) =>
      renderer.send('ui:browserHistoryNavigate', { browserPageId, direction: 'forward' })
  }
]

// Only the guest preload can tell whether a field or selection needs the key.
export function copyPageUrlNeedsGuestCheck(input: WindowShortcutInput): boolean {
  return (
    shortcutProducesText(input, process.platform) ||
    keybindingMatchesInput('Mod+C', input, process.platform)
  )
}

export function matchBrowserPageChord(
  input: WindowShortcutInput,
  keybindings: KeybindingOverrides | undefined,
  hasWorkspace: () => boolean
): BrowserPageChord | null {
  return (
    BROWSER_PAGE_CHORDS.find(
      ({ id }) =>
        keybindingMatchesAction(id, input, process.platform, keybindings) &&
        // Client-hosted panes have no workspace or annotation listener; leave the chord to the page.
        (id !== 'browser.annotateElement' || hasWorkspace())
    ) ?? null
  )
}
