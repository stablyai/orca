// Main's side of a remote desktop browser page (a page whose URL names a desktop forward this
// computer opened; see remote-desktop-sessions.ts). Main, not the page, holds the means to mint
// tickets, so it:
// - hands the page one single-use ticket per WebSocket (on load, and after each drop), backing off
//   and pausing on repeated failures; the page offers Reconnect, and reopening from the menu
//   resumes it. Tickets never touch the URL, the tab state or a log.
// - keeps the keyboard in the desktop while it has focus and gives it back to Orca on the release
//   chord (remote-desktop-keyboard.ts), telling the renderer so it can show the hint.
// - pastes this computer's clipboard into the sandbox only on a paste key in the desktop.
import { clipboard } from 'electron'
import { createHeldPasteKeys } from './remote-desktop-held-paste-keys'
import { translateMain } from '../i18n/main-i18n'
import { remoteDesktopPauseMessage as pauseMessage } from './remote-desktop-pause-copy'
import { isAgentInjectingInput } from '../browser/cdp/input/agent-input-injection'
import {
  isCloudRemoteDesktopUrl,
  type RemoteDesktopConnection,
  type RemoteDesktopPageState,
  type RemoteDesktopPauseReason
} from '../../shared/hosted-sandbox/cloud-remote-desktop'
import {
  onRemoteDesktopSessionRefreshed,
  remoteDesktopSessionForUrl,
  takeRemoteDesktopTicket,
  type RemoteDesktopSession
} from './remote-desktop-sessions'
import {
  createReleaseChordTracker,
  remoteDesktopPasteChord,
  type RemoteDesktopPasteChord
} from './remote-desktop-keyboard'

/** Consecutive connects that never reached the desktop before the page pauses with Reconnect. */
const MAX_FAILED_CONNECTS = 4
const RETRY_DELAYS_MS = [0, 1_000, 2_000, 4_000]
/** Floor between tickets, and a cap per minute, so a page that keeps dropping never spins mints. */
const MIN_MINT_INTERVAL_MS = 1_000
const MAX_MINTS_PER_MINUTE = 10
const MAX_PASTE_CHARS = 1 << 20
const PAGE_READY_TIMEOUT_MS = 10_000
/** How long, and how often, main watches a handed-over ticket become a connected session. */
const CONNECT_WATCH_MS = 20_000
const CONNECT_POLL_MS = 150

type RemoteDesktopGuestState = RemoteDesktopPageState

type RemoteDesktopGuestDeps = {
  browserPageId: string
  guest: Electron.WebContents
  platform?: NodeJS.Platform
  /** Renderer notices: hint visibility, and the release chord (the renderer moves focus out). */
  notify: (event: { kind: 'state'; state: RemoteDesktopGuestState } | { kind: 'release' }) => void
  readClipboard?: () => string | Promise<string>
  sleep?: (ms: number) => Promise<void>
}

const guestsWithDesktop = new WeakSet<Electron.WebContents>()

/** True while this guest shows a remote desktop: Orca's guest shortcut forwarding stands down. */
export function isRemoteDesktopGuest(guest: Electron.WebContents): boolean {
  return guestsWithDesktop.has(guest)
}

const WAIT_FOR_REQUEST = `(async () => {
  for (let i = 0; i < ${PAGE_READY_TIMEOUT_MS / 25} && !window.orcaDesktop; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  return window.orcaDesktop ? window.orcaDesktop.nextTicketRequest() : 'missing'
})()`

export function setupRemoteDesktopGuest(deps: RemoteDesktopGuestDeps): () => void {
  const { guest, browserPageId, notify } = deps
  const platform = deps.platform ?? process.platform
  const readClipboard = deps.readClipboard ?? (() => clipboard.readText())
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const releaseChord = createReleaseChordTracker(platform)
  let generation = 0
  let session: RemoteDesktopSession | null = null
  let stopRefreshListener = (): void => {}
  let disposed = false
  let published = ''
  let connection: RemoteDesktopConnection = 'none'
  let pauseReason: RemoteDesktopPauseReason | undefined
  /** The page's URL is shaped like a desktop (with or without a session on this computer). */
  let shaped = false
  /** Settles every in-flight page call when the page goes away (a torn-down page may never answer). */
  let cancelInFlight = (): void => {}
  let cancelled = new Promise<undefined>((resolve) => {
    cancelInFlight = () => resolve(undefined)
  })
  const cancelPageCalls = (): void => {
    cancelInFlight()
    cancelled = new Promise<undefined>((resolve) => {
      cancelInFlight = () => resolve(undefined)
    })
  }

  const alive = (gen: number): boolean => !disposed && gen === generation && !guest.isDestroyed()
  const publish = (): void => {
    const state: RemoteDesktopGuestState = {
      browserPageId,
      desktop: session !== null,
      captured: session !== null && !guest.isDestroyed() && guest.isFocused(),
      connection: session || shaped ? connection : 'none',
      ...(connection === 'paused' && pauseReason ? { reason: pauseReason } : {})
    }
    // Only changes, and nothing at all for ordinary pages' focus churn.
    const key = `${state.desktop}:${state.captured}:${shaped}:${state.connection}:${state.reason ?? ''}`
    if (key === published || (!state.desktop && !shaped && published === '')) {
      return
    }
    published = key
    notify({ kind: 'state', state })
  }
  const setConnection = (
    gen: number,
    next: RemoteDesktopConnection,
    reason?: RemoteDesktopPauseReason
  ): void => {
    if (!alive(gen)) {
      return
    }
    connection = next
    pauseReason = next === 'paused' ? reason : undefined
    publish()
  }
  /** The page says when its session is up; main only knows it handed over a ticket. */
  const watchConnected = async (gen: number): Promise<void> => {
    const until = Date.now() + CONNECT_WATCH_MS
    while (alive(gen) && connection === 'connecting' && Date.now() < until) {
      const pageState = await run(gen, 'window.orcaDesktop && window.orcaDesktop.state()')
      if (pageState === 'connected') {
        setConnection(gen, 'connected')
        return
      }
      if (pageState !== 'connecting' && pageState !== 'idle') {
        return
      }
      await sleep(CONNECT_POLL_MS)
    }
  }
  const run = async (gen: number, code: string): Promise<unknown> => {
    if (!alive(gen)) {
      return undefined
    }
    try {
      return await Promise.race([guest.executeJavaScript(code), cancelled])
    } catch {
      return undefined
    }
  }

  async function driveTickets(gen: number, current: RemoteDesktopSession): Promise<void> {
    let failures = 0
    let refused = false
    let lastMintAt = 0
    let mintTimes: number[] = []
    while (alive(gen)) {
      const ask = await run(gen, WAIT_FOR_REQUEST)
      if (!alive(gen) || (ask !== 'ticket' && ask !== 'retry')) {
        return
      }
      setConnection(gen, 'connecting')
      // 'retry': the last ticket never got a session (refused, or the forward was down).
      failures = ask === 'retry' || refused ? failures + 1 : 0
      refused = false
      if (failures >= MAX_FAILED_CONNECTS) {
        failures = 0
        await pause(gen, 'failed')
        continue
      }
      // Even sessions that connect and then drop at once never mint faster than this.
      const sinceLast = Date.now() - lastMintAt
      await sleep(Math.max(RETRY_DELAYS_MS[failures] ?? 4_000, MIN_MINT_INTERVAL_MS - sinceLast))
      // The forward may have closed meanwhile; a page now on that port gets nothing.
      if (!alive(gen) || remoteDesktopSessionForUrl(guest.getURL()) !== current) {
        // Its forward closed (the sandbox slept, or this computer dropped it): the renderer
        // reopens the desktop once the sandbox is awake.
        if (alive(gen)) {
          session = null
          guestsWithDesktop.delete(guest)
          setConnection(gen, 'none')
        }
        return
      }
      mintTimes = mintTimes.filter((at) => Date.now() - at < 60_000)
      if (mintTimes.length >= MAX_MINTS_PER_MINUTE) {
        mintTimes = []
        await pause(gen, 'failed')
        continue
      }
      lastMintAt = Date.now()
      mintTimes.push(lastMintAt)
      const minted = await takeRemoteDesktopTicket(current)
      if (!minted.ok) {
        failures = 0
        await pause(gen, minted.reason)
        continue
      }
      const started = await run(gen, `window.orcaDesktop.connect(${JSON.stringify(minted.ticket)})`)
      // Anything but a started attempt still counts against the budget, so this never spins.
      refused = started !== 'connecting'
      if (!refused) {
        void watchConnected(gen)
      }
    }
  }

  async function pause(gen: number, reason: RemoteDesktopPauseReason): Promise<void> {
    setConnection(gen, 'paused', reason)
    const label = translateMain('components.cloudRemoteDesktop.reconnect', 'Reconnect')
    await run(
      gen,
      `window.orcaDesktop.pause(${JSON.stringify(pauseMessage(reason))}, ${JSON.stringify(label)}, ${JSON.stringify(reason === 'asleep' || reason === 'archived' || reason === 'starting' ? 'neutral' : 'error')})`
    )
  }

  const onLoad = (): void => {
    generation += 1
    cancelPageCalls()
    const gen = generation
    stopRefreshListener()
    stopRefreshListener = () => {}
    const url = guest.getURL()
    session = remoteDesktopSessionForUrl(url)
    shaped = isCloudRemoteDesktopUrl(url)
    connection = session ? 'connecting' : 'none'
    pauseReason = undefined
    if (session) {
      guestsWithDesktop.add(guest)
      // Reopening from the menu resumes a page that stopped retrying (asleep, then woken).
      stopRefreshListener = onRemoteDesktopSessionRefreshed(session.localPort, () => {
        void run(gen, 'window.orcaDesktop && window.orcaDesktop.resume()').then((resumed) => {
          if (resumed === true) {
            setConnection(gen, 'connecting')
          }
        })
      })
      void driveTickets(gen, session)
    } else {
      guestsWithDesktop.delete(guest)
    }
    publish()
  }

  const onNavigate = (
    details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>
  ): void => {
    if (details.isMainFrame && !details.isSameDocument && session) {
      // Leaving the page: stop handing it tickets until the next load says what it is.
      generation += 1
      cancelPageCalls()
      session = null
      shaped = false
      connection = 'none'
      pauseReason = undefined
      guestsWithDesktop.delete(guest)
      stopRefreshListener()
      publish()
    }
  }

  // Async by nature: keys typed in the same instant can reach the sandbox before the replayed one.
  const pasteInto = async (
    gen: number,
    text: string,
    chord: RemoteDesktopPasteChord
  ): Promise<void> => {
    await run(gen, `window.orcaDesktop.paste(${JSON.stringify(text)}, ${JSON.stringify(chord)})`)
  }

  const heldKeys = createHeldPasteKeys(guest, () => Date.now())
  const onInput = (event: Electron.Event, input: Electron.Input): void => {
    if (!session || isAgentInjectingInput(guest)) {
      return
    }
    if (releaseChord(input)) {
      notify({ kind: 'release' })
      return
    }
    const chord = remoteDesktopPasteChord(input, platform)
    // A key handed back after an empty async read passes through, not held again.
    if (!chord || heldKeys.takeReplay()) {
      return
    }
    if (input.isAutoRepeat) {
      if (chord.kind === 'mac') {
        event.preventDefault()
      }
      return
    }
    // Read only on a paste key in the desktop: the sandbox never sees the clipboard otherwise.
    const read = readClipboard()
    if (typeof read !== 'string') {
      // Async read: hold the key; push the text, or hand the key back when there's nothing to push.
      event.preventDefault()
      const push = (text: string) => text && text.length <= MAX_PASTE_CHARS
      void read.then(
        (text) => (push(text) ? void pasteInto(generation, text, chord) : heldKeys.replay(input)),
        () => heldKeys.replay(input)
      )
      return
    }
    if (!read || read.length > MAX_PASTE_CHARS) {
      return
    }
    // Always pushed: the sandbox's clipboard may have changed by a route that never reached
    // this computer (an agent's xclip), so "it already has this text" cannot be assumed.
    event.preventDefault()
    void pasteInto(generation, read, chord)
  }

  guest.on('did-finish-load', onLoad)
  guest.on('did-start-navigation', onNavigate)
  guest.on('before-input-event', onInput)
  guest.on('focus', publish)
  guest.on('blur', publish)
  try {
    // Attached after the page already loaded (reattach): read it now.
    if (!guest.isLoading() && guest.getURL()) {
      onLoad()
    }
  } catch {
    // A destroyed (or partial test) guest has nothing loaded to read.
  }
  return () => {
    disposed = true
    cancelPageCalls()
    stopRefreshListener()
    guestsWithDesktop.delete(guest)
    try {
      guest.off('did-finish-load', onLoad)
      guest.off('did-start-navigation', onNavigate)
      guest.off('before-input-event', onInput)
      guest.off('focus', publish)
      guest.off('blur', publish)
    } catch {
      // The guest may already be destroyed.
    }
    if (session || shaped) {
      session = null
      shaped = false
      connection = 'none'
      pauseReason = undefined
      publish()
    }
  }
}
