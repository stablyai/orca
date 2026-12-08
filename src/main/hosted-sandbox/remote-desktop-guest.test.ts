import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ clipboard: { readText: () => '' } }))
vi.mock('../i18n/main-i18n', () => ({
  translateMain: (_key: string, fallback: string) => fallback
}))
vi.mock('../browser/cdp/input/agent-input-injection', () => ({
  isAgentInjectingInput: () => false
}))

import {
  registerRemoteDesktopSession,
  resetRemoteDesktopSessionsForTest,
  type RemoteDesktopMintResult
} from './remote-desktop-sessions'
import { isRemoteDesktopGuest, setupRemoteDesktopGuest } from './remote-desktop-guest'

const DESKTOP_URL = 'http://localhost:6081/vnc.html?autoconnect=0&reconnect=0&resize=remote'
const ticket = (n: number): string => String(n).padStart(43, 't')
/** Fixed, far-future expiry: these tests never depend on the clock. */
const FAR_FUTURE = 4_000_000_000_000

/** A guest whose page answers orcaDesktop calls from a script the test controls. */
class FakeGuest extends EventEmitter {
  url = DESKTOP_URL
  focused = false
  destroyed = false
  calls: string[] = []
  /** Pending nextTicketRequest() answers, resolved by the test. */
  private waiters: ((answer: string) => void)[] = []
  connectAnswer = 'connecting'
  pasteAnswer = true
  /** What window.orcaDesktop.state() answers (main watches a handed-over ticket connect). */
  pageState: unknown = true

  getURL(): string {
    return this.url
  }
  isLoading(): boolean {
    return false
  }
  isFocused(): boolean {
    return this.focused
  }
  isDestroyed(): boolean {
    return this.destroyed
  }
  async executeJavaScript(code: string): Promise<unknown> {
    this.calls.push(code)
    if (code.includes('nextTicketRequest')) {
      return new Promise((resolve) => this.waiters.push(resolve))
    }
    if (code.includes('orcaDesktop.connect(')) {
      return this.connectAnswer
    }
    if (code.includes('orcaDesktop.paste(')) {
      return this.pasteAnswer
    }
    if (code.includes('orcaDesktop.state()')) {
      return this.pageState
    }
    return true
  }
  /** The page asks for a ticket ('ticket') or reports a failed attempt ('retry'). */
  ask(answer: 'ticket' | 'retry'): void {
    this.waiters.shift()?.(answer)
  }
  get waiting(): number {
    return this.waiters.length
  }
  sent: Electron.KeyboardInputEvent[] = []
  sendInputEvent(event: Electron.KeyboardInputEvent): void {
    this.sent.push(event)
  }
  key(input: Partial<Electron.Input>): { prevented: boolean } {
    const event = { prevented: false, preventDefault: () => (event.prevented = true) }
    this.emit('before-input-event', event, {
      type: 'keyDown',
      key: '',
      code: '',
      control: false,
      alt: false,
      meta: false,
      shift: false,
      isAutoRepeat: false,
      ...input
    })
    return event
  }
}

function asWebContents(guest: FakeGuest): Electron.WebContents {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeGuest implements every WebContents member the driver calls (on/off, getURL, isLoading, isFocused, isDestroyed, executeJavaScript).
  return guest as unknown as Electron.WebContents
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

function setup(
  options: {
    clipboard?: string
    platform?: NodeJS.Platform
    readClipboard?: () => string | Promise<string>
  } = {}
) {
  const guest = new FakeGuest()
  const minted: string[] = []
  let next = 1
  let mintResult: () => RemoteDesktopMintResult = () => {
    const value = ticket((next += 1))
    minted.push(value)
    return { ok: true, ticket: value, expiresAt: FAR_FUTURE }
  }
  registerRemoteDesktopSession(
    {
      environmentId: 'env-1',
      localPort: 6081,
      path: 'vnc.html',
      mint: async () => mintResult()
    },
    { ticket: ticket(1), expiresAt: FAR_FUTURE }
  )
  const events: unknown[] = []
  const stop = setupRemoteDesktopGuest({
    browserPageId: 'page-1',
    guest: asWebContents(guest),
    platform: options.platform ?? 'darwin',
    notify: (event) => events.push(event),
    readClipboard: options.readClipboard ?? (() => options.clipboard ?? ''),
    sleep: async () => {}
  })
  return {
    guest,
    minted,
    events,
    stop,
    failMint: (reason: 'asleep' | 'unavailable') => {
      mintResult = () => ({ ok: false, reason })
    }
  }
}

const connects = (guest: FakeGuest): string[] =>
  guest.calls.filter((c) => c.includes('orcaDesktop.connect('))

describe('remote desktop page driver', () => {
  beforeEach(() => resetRemoteDesktopSessionsForTest())

  it('hands the page the open’s ticket first, then a fresh one for each reconnect', async () => {
    const { guest } = setup()
    expect(isRemoteDesktopGuest(asWebContents(guest))).toBe(true)
    await flush()
    guest.ask('ticket')
    await flush()
    expect(connects(guest)).toEqual([`window.orcaDesktop.connect("${ticket(1)}")`])
    // The session dropped (forward re-dial, desktop restart): a new ticket, never the spent one.
    guest.ask('ticket')
    await flush()
    expect(connects(guest).at(-1)).toBe(`window.orcaDesktop.connect("${ticket(2)}")`)
  })

  it('pauses with Reconnect after repeated failed attempts instead of spinning', async () => {
    const { guest } = setup()
    await flush()
    // One try and three retries, then the page waits for a person.
    for (let i = 0; i < 5; i += 1) {
      guest.ask(i === 0 ? 'ticket' : 'retry')
      await flush()
    }
    expect(connects(guest)).toHaveLength(4)
    expect(guest.calls.at(-2)).toContain('window.orcaDesktop.pause(')
    expect(guest.calls.at(-2)).toContain('The remote desktop disconnected.')
  })

  it('says the sandbox is asleep when no ticket can be minted, and resumes on reopen', async () => {
    const { guest, failMint } = setup()
    await flush()
    guest.ask('ticket') // uses the open's ticket
    await flush()
    failMint('asleep')
    guest.ask('ticket')
    await flush()
    expect(guest.calls.at(-2)).toContain('This workspace is asleep.')
    // Open remote desktop again: main wakes the paused page.
    registerRemoteDesktopSession(
      {
        environmentId: 'env-1',
        localPort: 6081,
        path: 'vnc.html',
        mint: async () => ({ ok: false, reason: 'asleep' })
      },
      null
    )
    expect(guest.calls.at(-1)).toContain('orcaDesktop.resume()')
  })

  it('ignores pages that are not this computer’s desktop forwards', async () => {
    resetRemoteDesktopSessionsForTest()
    const guest = new FakeGuest()
    guest.url = 'http://localhost:6081/vnc.html'
    const stop = setupRemoteDesktopGuest({
      browserPageId: 'page-2',
      guest: asWebContents(guest),
      notify: () => {},
      readClipboard: () => 'secret',
      sleep: async () => {}
    })
    await flush()
    expect(isRemoteDesktopGuest(asWebContents(guest))).toBe(false)
    expect(guest.calls).toEqual([])
    expect(guest.key({ key: 'v', code: 'KeyV', meta: true }).prevented).toBe(false)
    stop()
  })

  it('reads the clipboard only on a paste key, and pushes it on every paste', async () => {
    const { guest } = setup({ clipboard: 'from this computer', platform: 'linux' })
    await flush()
    guest.ask('ticket')
    await flush()
    expect(guest.key({ key: 'a', code: 'KeyA', control: true }).prevented).toBe(false)
    expect(guest.calls.some((c) => c.includes('paste('))).toBe(false)
    expect(guest.key({ key: 'v', code: 'KeyV', control: true }).prevented).toBe(true)
    await flush()
    expect(guest.calls.at(-1)).toBe(
      'window.orcaDesktop.paste("from this computer", {"kind":"replay","key":"v"})'
    )
    // Same text again is pushed again: the sandbox's clipboard may have changed meanwhile.
    expect(guest.key({ key: 'v', code: 'KeyV', control: true }).prevented).toBe(true)
    // Auto-repeat of a Linux paste key passes through untouched.
    expect(guest.key({ key: 'v', code: 'KeyV', control: true, isAutoRepeat: true }).prevented).toBe(
      false
    )
  })

  it('turns Cmd+V into a sandbox paste on macOS', async () => {
    const { guest } = setup({ clipboard: 'hi' })
    await flush()
    expect(guest.key({ key: 'v', code: 'KeyV', meta: true }).prevented).toBe(true)
    await flush()
    expect(guest.calls.at(-1)).toBe('window.orcaDesktop.paste("hi", {"kind":"mac"})')
  })

  it("pushes an async clipboard read's text", async () => {
    const { guest } = setup({ readClipboard: async () => 'async text' })
    await flush()
    expect(guest.key({ key: 'v', code: 'KeyV', meta: true }).prevented).toBe(true)
    await flush()
    expect(guest.calls.at(-1)).toBe('window.orcaDesktop.paste("async text", {"kind":"mac"})')
    expect(guest.sent).toEqual([])
  })

  it.each([
    ['an empty clipboard', async () => ''],
    ['text over the paste limit', async () => 'x'.repeat((1 << 20) + 1)],
    [
      'a failed read',
      async () => {
        throw new Error('no clipboard')
      }
    ]
  ])('hands the held paste key back to the page for %s', async (_case, readClipboard) => {
    const { guest } = setup({ readClipboard })
    await flush()
    expect(guest.key({ key: 'v', code: 'KeyV', meta: true }).prevented).toBe(true)
    await flush()
    expect(guest.calls.some((c) => c.includes('paste('))).toBe(false)
    expect(guest.sent).toEqual([{ type: 'keyDown', keyCode: 'v', modifiers: ['meta'] }])
    // The replayed key comes back through before-input-event and goes through to the page.
    expect(guest.key({ key: 'v', code: 'KeyV', meta: true }).prevented).toBe(false)
    // The next real paste key is held again.
    expect(guest.key({ key: 'v', code: 'KeyV', meta: true }).prevented).toBe(true)
  })

  it('reports keyboard capture and the release chord to the renderer', async () => {
    const { guest, events } = setup()
    guest.focused = true
    guest.emit('focus')
    expect(events.at(-1)).toEqual({
      kind: 'state',
      state: { browserPageId: 'page-1', desktop: true, captured: true, connection: 'connecting' }
    })
    guest.key({ type: 'keyDown', key: 'Control', control: true })
    guest.key({ type: 'keyDown', key: 'Meta', control: true, meta: true })
    guest.key({ type: 'keyUp', key: 'Meta', control: true })
    expect(events.at(-1)).toEqual({ kind: 'release' })
  })

  it('never strands a page call when the page goes away mid-call', async () => {
    const { guest } = setup()
    await flush()
    expect(guest.waiting).toBe(1) // nextTicketRequest() pending in the page
    guest.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    await flush()
    // The pending call settled (cancelled) and the driver stopped: no connect, no new request.
    expect(connects(guest)).toEqual([])
    expect(guest.calls.filter((c) => c.includes('nextTicketRequest'))).toHaveLength(1)
  })

  it('stops driving the page when it navigates away or the tab closes', async () => {
    const { guest, events, stop } = setup()
    await flush()
    guest.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    expect(isRemoteDesktopGuest(asWebContents(guest))).toBe(false)
    guest.ask('ticket')
    await flush()
    expect(connects(guest)).toEqual([])
    guest.url = DESKTOP_URL
    guest.emit('did-finish-load')
    expect(isRemoteDesktopGuest(asWebContents(guest))).toBe(true)
    stop()
    expect(isRemoteDesktopGuest(asWebContents(guest))).toBe(false)
    expect(events.at(-1)).toEqual({
      kind: 'state',
      state: { browserPageId: 'page-1', desktop: false, captured: false, connection: 'none' }
    })
  })

  it('reports connected once the page says its session is up', async () => {
    const { guest, events } = setup()
    guest.pageState = 'connected'
    await flush()
    guest.ask('ticket')
    await flush()
    expect(events.at(-1)).toEqual({
      kind: 'state',
      state: { browserPageId: 'page-1', desktop: true, captured: false, connection: 'connected' }
    })
  })

  it('reports a pause with its reason, so the tab can show the asleep state', async () => {
    const { guest, events, failMint } = setup()
    await flush()
    guest.ask('ticket')
    await flush()
    failMint('asleep')
    guest.ask('ticket')
    await flush()
    expect(events.at(-1)).toEqual({
      kind: 'state',
      state: {
        browserPageId: 'page-1',
        desktop: true,
        captured: false,
        connection: 'paused',
        reason: 'asleep'
      }
    })
  })

  it('reports no session for a desktop page this computer has no forward for (restored tab)', async () => {
    resetRemoteDesktopSessionsForTest()
    const guest = new FakeGuest()
    const events: unknown[] = []
    const stop = setupRemoteDesktopGuest({
      browserPageId: 'page-3',
      guest: asWebContents(guest),
      notify: (event) => events.push(event),
      sleep: async () => {}
    })
    await flush()
    expect(guest.calls).toEqual([])
    expect(events).toEqual([
      {
        kind: 'state',
        state: { browserPageId: 'page-3', desktop: false, captured: false, connection: 'none' }
      }
    ])
    stop()
  })

  it('drops to no session when the forward closed under a page that needs a new ticket', async () => {
    resetRemoteDesktopSessionsForTest()
    let live = true
    registerRemoteDesktopSession(
      {
        environmentId: 'env-1',
        localPort: 6081,
        path: 'vnc.html',
        mint: async () => ({ ok: true, ticket: ticket(9), expiresAt: FAR_FUTURE }),
        isLive: () => live
      },
      { ticket: ticket(1), expiresAt: FAR_FUTURE }
    )
    const guest = new FakeGuest()
    const events: { kind: string; state?: { connection: string } }[] = []
    setupRemoteDesktopGuest({
      browserPageId: 'page-4',
      guest: asWebContents(guest),
      notify: (event) => events.push(event),
      sleep: async () => {}
    })
    await flush()
    guest.ask('ticket')
    await flush()
    live = false // the sandbox slept: its forward closed
    guest.ask('ticket')
    await flush()
    expect(events.at(-1)?.state?.connection).toBe('none')
    expect(isRemoteDesktopGuest(asWebContents(guest))).toBe(false)
  })
})
