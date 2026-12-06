// @vitest-environment happy-dom
import { Terminal } from '@xterm/xterm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { installDashboardPreviewLinkInteraction } from './dashboard-preview-link-interaction'
import type { DashboardPreviewLinkSource } from './dashboard-preview-http-actions'

const state = vi.hoisted(() => {
  const opened: unknown[] = []
  return { pending: true, opened, discoveryOpens: 0, shown: 0 }
})
vi.mock('@/lib/links/preferences/link-discovery', () => ({
  isLinkDiscoveryPending: () => state.pending
}))
vi.mock('@/components/link-actions/link-discovery-request', () => ({
  linkDiscoveryContext: () => ({ linkIntent: null, groupIntent: null, clickHostId: 'local' }),
  showLinkDiscovery: () => {
    state.shown += 1
  }
}))
const DESTINATIONS = { primary: 'system', alternate: 'orca' } as const
vi.mock('./dashboard-preview-http-actions', () => ({
  dashboardPreviewHttpActions: () => ({
    owner: { kind: 'local' },
    canOpen: true,
    destinations: DESTINATIONS,
    primary: { label: 'System browser', run: () => {} },
    secondaryActions: [],
    rememberEligible: true,
    open: (destination: unknown) => state.opened.push(destination),
    openDiscovery: () => {
      state.discoveryOpens += 1
    }
  }),
  dashboardPreviewDiscoveryRoute: () => ({
    sourceOwner: { kind: 'local' },
    destinations: DESTINATIONS
  })
}))

const URL = 'https://example.com/'
const PRESS = '\x1b[<0;9;1M'
const RELEASE = '\x1b[<0;9;1m'
// Happy-dom reports a non-Mac user agent, so Ctrl is the link modifier.
const CMD = { ctrlKey: true }
const cleanups: (() => void)[] = []

/** Production discovery requires a trusted gesture; happy-dom marks dispatched events untrusted. */
function trustedMouseEvent(type: string, init: MouseEventInit): MouseEvent {
  return Object.defineProperty(new MouseEvent(type, init), 'isTrusted', { value: true })
}

beforeEach(() => {
  Object.assign(state, { pending: true, opened: [], discoveryOpens: 0, shown: 0 })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: xterm's DOM renderer only calls measureText on this context.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    measureText: () => ({ width: 10 })
  } as unknown as CanvasRenderingContext2D)
  // 80×24 cells of 10×10 px, so clientX 85 lands on column 9 of row 1, inside the URL.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 240))
})

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
  vi.restoreAllMocks()
})

/** A Dashboard preview of a mouse-reporting TUI under plain-click None, with discovery pending. */
async function dashboardPreview() {
  const container = document.createElement('div')
  document.body.append(container)
  const terminal = new Terminal({ cols: 80, rows: 24 })
  terminal.open(container)
  const write = (data: string) => new Promise<void>((resolve) => terminal.write(data, resolve))
  await write(`see ${URL} now\r\n`)
  const forwarded: string[] = []
  const interaction = installDashboardPreviewLinkInteraction(terminal, {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a settings fake: link routing reads only the click behavior.
    getSettings: () => ({ terminalLinkClickBehavior: 'none' }) as GlobalSettings,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a source fake: the mocked actions module reads none of its fields.
    getSource: () => ({ worktreeId: 'w', tabId: 'tab' }) as DashboardPreviewLinkSource,
    onForegroundOpen: () => undefined,
    request: () => {},
    close: () => {},
    sendInput: (data) => {
      forwarded.push(data)
      return true
    }
  })
  const element = terminal.element!
  // Xterm reports the press from its element and the release from a document listener.
  const press = () => interaction.sendInput(PRESS)
  const release = () => interaction.sendInput(RELEASE)
  element.addEventListener('mousedown', press)
  document.addEventListener('mouseup', release)
  cleanups.push(() => {
    element.removeEventListener('mousedown', press)
    document.removeEventListener('mouseup', release)
    interaction.dispose()
    terminal.dispose()
    container.remove()
  })
  const screen = element.querySelector('.xterm-screen')!
  const options = { bubbles: true, cancelable: true, button: 0, clientX: 85, clientY: 5, ...CMD }
  return {
    forwarded,
    write,
    pressLink: () => screen.dispatchEvent(trustedMouseEvent('mousedown', options)),
    /** Moves past the drag threshold while staying on the URL. */
    dragWithinLink: () =>
      screen.dispatchEvent(
        new MouseEvent('mousemove', { ...options, clientX: options.clientX + 10 })
      ),
    /** The preview's own mouseup fallback activates the link; blur then settles the deferral. */
    releaseLink: (keys: MouseEventInit = {}) => {
      screen.dispatchEvent(trustedMouseEvent('mouseup', { ...options, ...keys }))
      window.dispatchEvent(new Event('blur'))
    }
  }
}

describe('a Dashboard preview direct open claims a held discovery press (C16 F3)', () => {
  it('Shift added before release: one direct open, zero forwarded reports, no Remember', async () => {
    const preview = await dashboardPreview()
    preview.pressLink()
    preview.releaseLink({ shiftKey: true })
    expect(state.opened).toEqual(['system'])
    expect(state.shown).toBe(0)
    expect(state.discoveryOpens).toBe(0)
    expect(preview.forwarded).toEqual([])
  })

  it('a stale trigger declines without a direct open, and the held press replays', async () => {
    const preview = await dashboardPreview()
    preview.pressLink()
    // The link's row is rewritten before release, so the armed trigger is no longer live.
    await preview.write('\x1b[1;1Hsee https://example.com/ new')
    preview.releaseLink()
    expect(state.opened).toEqual([])
    expect(state.shown).toBe(0)
    expect(preview.forwarded).toEqual([PRESS, RELEASE])
  })

  it('a press a drag already released to the PTY is not opened by a Shift release', async () => {
    const preview = await dashboardPreview()
    preview.pressLink()
    preview.dragWithinLink()
    expect(preview.forwarded).toEqual([PRESS])
    preview.releaseLink({ shiftKey: true })
    expect(state.opened).toEqual([])
    expect(state.shown).toBe(0)
    expect(preview.forwarded).toEqual([PRESS, RELEASE])
  })

  it('an ordinary direct open with no discovery pending still opens', async () => {
    state.pending = false
    const preview = await dashboardPreview()
    preview.pressLink()
    preview.releaseLink()
    expect(state.opened).toEqual(['system'])
    expect(state.shown).toBe(0)
  })
})
