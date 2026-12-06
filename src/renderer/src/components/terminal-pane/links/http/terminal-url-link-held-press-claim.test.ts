// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Terminal } from '@xterm/xterm'
import type * as HttpLinkDestinations from '@/lib/browser/navigation/http-link-destinations'
import type { LinkDiscoveryTrigger } from '@/components/link-actions/link-discovery-interaction'
import type { TerminalLinkActionContext } from '../terminal-link-action-request'
import { installTerminalLinkPtyMouseSuppression } from '../gestures/terminal-link-pty-mouse-suppression'
import { handleTerminalHttpLink } from './terminal-url-link-hit-testing'

const { openRoutedHttpLink, showLinkDiscovery } = vi.hoisted(() => ({
  openRoutedHttpLink: vi.fn(),
  showLinkDiscovery: vi.fn()
}))
vi.mock('@/lib/browser/navigation/http-link-destinations', async (importOriginal) => ({
  ...(await importOriginal<typeof HttpLinkDestinations>()),
  openRoutedHttpLink
}))
// Discovery is pending and this pane may offer it; the trigger and the gesture are what vary.
vi.mock('@/lib/links/preferences/link-discovery', () => ({ isLinkDiscoveryPending: () => true }))
vi.mock('@/components/link-actions/link-discovery-request', () => ({
  linkDiscoveryContext: () => ({ linkIntent: null, groupIntent: null, clickHostId: 'local' }),
  showLinkDiscovery
}))

const URL = 'https://example.com/'
const PRESS = '\x1b[<0;9;1M'
const RELEASE = '\x1b[<0;9;1m'
// Happy-dom reports a non-Mac user agent, so Ctrl is the link modifier.
const CMD = { ctrlKey: true }
const cleanups: (() => void)[] = []

beforeEach(() => {
  openRoutedHttpLink.mockReset()
  showLinkDiscovery.mockReset()
})

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

/** A mouse-reporting pane whose Cmd press armed discovery, so its reports are held back. */
function paneWithHeldDiscoveryPress(trigger: LinkDiscoveryTrigger | null) {
  const element = document.createElement('div')
  document.body.append(element)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a terminal fake: the suppression reads only element and options.
  const terminal = { element, options: {} } as unknown as Terminal
  const suppression = installTerminalLinkPtyMouseSuppression(
    terminal,
    () => false,
    () => false,
    () => true,
    () => true
  )
  const forwarded: string[] = []
  const emit = (data: string) => suppression.handlePtyInput(data, (d) => forwarded.push(d))
  // Xterm reports the press from its element and the release from a document listener.
  const press = () => emit(PRESS)
  const releaseReport = () => emit(RELEASE)
  element.addEventListener('mousedown', press)
  document.addEventListener('mouseup', releaseReport)
  const take = vi.fn(() => trigger)
  const context: TerminalLinkActionContext = {
    paneId: 1,
    pointerGesture: { canRequestAction: () => true, dispose: () => {} },
    // The pane binding's own claim, as the mount wires it.
    claimPtyMouse: suppression.claimAction,
    claimDirectPtyMouse: suppression.claimDirectAction,
    request: () => {},
    focusTerminal: () => {},
    plainClickBehavior: 'none',
    httpPlainClickBehavior: 'none',
    middleClickBehavior: 'none',
    discovery: {
      take,
      close: () => {},
      currentRoute: () => ({
        sourceOwner: { kind: 'local' },
        destinations: { primary: 'system', alternate: 'orca' }
      })
    }
  }
  cleanups.push(() => {
    element.removeEventListener('mousedown', press)
    document.removeEventListener('mouseup', releaseReport)
    suppression.dispose()
    element.remove()
  })
  const options = { bubbles: true, cancelable: true, button: 0, ...CMD }
  element.dispatchEvent(new MouseEvent('mousedown', options))
  /** Releases with the given keys, lets the link handler run, then settles the deferral. */
  const release = (keys: MouseEventInit): boolean => {
    element.dispatchEvent(new MouseEvent('mouseup', { ...options, ...keys }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a trusted release: discovery reads isTrusted, button and modifier keys.
    const event = {
      button: 0,
      altKey: false,
      shiftKey: false,
      clientX: 0,
      clientY: 0,
      isTrusted: true,
      defaultPrevented: false,
      preventDefault: () => {},
      ...CMD,
      ...keys
    } as unknown as MouseEvent
    const handled = handleTerminalHttpLink(URL, event, {
      worktreeId: 'w',
      sourceTabId: 'tab',
      sourceOwner: { kind: 'local' },
      linkActionContext: context,
      actionDestinations: { primary: 'system', alternate: 'orca' }
    })
    // Blur settles the deferral through the same finish as its 0 ms fallback.
    window.dispatchEvent(new Event('blur'))
    return handled
  }
  /** Settles the deferral before release, as a drag or leaving the pane does. */
  const releaseToPty = () => document.dispatchEvent(new Event('mouseleave'))
  return { forwarded, take, release, releaseToPty }
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an opaque trigger: the direct path never reads it.
const TRIGGER = {} as LinkDiscoveryTrigger

describe('a terminal direct open claims a held discovery press (C16 F3)', () => {
  it('Shift added before release: one direct open, zero forwarded reports, no Remember', () => {
    const pane = paneWithHeldDiscoveryPress(TRIGGER)
    expect(pane.release({ shiftKey: true })).toBe(true)
    expect(openRoutedHttpLink).toHaveBeenCalledOnce()
    expect(openRoutedHttpLink.mock.calls[0]![1].onAdmission).toBeUndefined()
    expect(showLinkDiscovery).not.toHaveBeenCalled()
    expect(pane.take).not.toHaveBeenCalled()
    expect(pane.forwarded).toEqual([])
  })

  it('a stale trigger declines without a direct open, and the held press replays', () => {
    const pane = paneWithHeldDiscoveryPress(null)
    expect(pane.release({})).toBe(false)
    expect(pane.take).toHaveBeenCalledOnce()
    expect(openRoutedHttpLink).not.toHaveBeenCalled()
    expect(showLinkDiscovery).not.toHaveBeenCalled()
    expect(pane.forwarded).toEqual([PRESS, RELEASE])
  })

  it('a press already released to the PTY is not opened by a Shift release', () => {
    const pane = paneWithHeldDiscoveryPress(TRIGGER)
    pane.releaseToPty()
    expect(pane.forwarded).toEqual([PRESS])
    expect(pane.release({ shiftKey: true })).toBe(false)
    expect(openRoutedHttpLink).not.toHaveBeenCalled()
    expect(pane.forwarded).toEqual([PRESS, RELEASE])
  })

  it('an ordinary direct open with nothing held still opens', () => {
    expect(
      handleTerminalHttpLink(
        URL,
        new MouseEvent('click', { button: 0, metaKey: true, ctrlKey: true }),
        {
          worktreeId: 'w',
          sourceOwner: { kind: 'local' },
          actionDestinations: { primary: 'system', alternate: 'orca' }
        }
      )
    ).toBe(true)
    expect(openRoutedHttpLink).toHaveBeenCalledOnce()
    expect(openRoutedHttpLink.mock.calls[0]![1].forceDestination).toBe('system')
  })
})
