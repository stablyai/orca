import { randomUUID } from 'node:crypto'
import { StringDecoder } from 'node:string_decoder'
import type { RuntimeClient } from '../../runtime/client'
import { openRuntimeStream } from '../../runtime/connection/runtime-stream'
import type { RuntimeStream } from '../../runtime/connection/runtime-stream-types'
import { RuntimeClientError } from '../../runtime/connection/types'
import {
  AttachInputScanner,
  type AttachInputPart,
  type AttachInputScan
} from './terminal-attach-input-scanner'
import { ATTACHED_MODES_RESET, LocalTtySession } from './local-tty-session'
import { TerminalAttachInput } from './terminal-attach-input'
import { WS_OUTBOUND_DEFAULT_MAX_QUEUED_BYTES } from '#shared/network/websocket/ws-outbound-backpressure-queue'

export type TerminalAttachOutcome =
  | { kind: 'detached' }
  | { kind: 'ended' }
  | { kind: 'no-process' }
  | { kind: 'disconnected' }
  | { kind: 'error'; error: unknown }
  | { kind: 'cancelled' }

function field(raw: unknown, key: string): unknown {
  return typeof raw === 'object' && raw !== null ? Reflect.get(raw, key) : undefined
}

function text(raw: unknown, key: string): string | undefined {
  const value = field(raw, key)
  return typeof value === 'string' ? value : undefined
}

function lines(raw: unknown): string[] {
  const value = field(raw, 'lines')
  return Array.isArray(value) ? value.filter((line) => typeof line === 'string') : []
}

const RESIZE_DEBOUNCE_MS = 60

function localViewport(): { cols: number; rows: number } {
  const clamp = (value: number | undefined, max: number, fallback: number) =>
    Math.min(max, Math.max(1, Math.floor(value || fallback)))
  return {
    cols: clamp(process.stdout.columns, 1000, 80),
    rows: clamp(process.stdout.rows, 500, 24)
  }
}

const DETACH_FLUSH_LIMIT_MS = 1_000
// The host drops a reader that falls this far behind; a console that does (async on Windows) ends the attach the same way.
const MAX_OUTPUT_BACKLOG_BYTES = WS_OUTBOUND_DEFAULT_MAX_QUEUED_BYTES
const CTRL_C = '\u0003'
// An attached program leaving its alternate screen, or resetting the terminal (RIS), must not leave ours, or the rest lands in the user's own screen and scrollback.
// oxlint-disable-next-line no-control-regex -- matches the ESC that starts the mode change
const SCREEN_LEAVE_RE = /\u001b\[\?([0-9;]*)l|\u001bc/g
// RIS within the attachment: its modes, charset and screen, but not the user's screen it would clear. Starts with ESC, like the RIS it replaces, so an ESC already written at a frame's end still starts it.
const ATTACHED_RESET = `\u001b(B${ATTACHED_MODES_RESET}\u001b[H\u001b[2J`
const ALT_SCREEN_MODES: ReadonlySet<string> = new Set(['47', '1047', '1049'])
// A leave or RIS split across frames: the private-mode start or lone ESC that ends one frame, never a whole leave.
// oxlint-disable-next-line no-control-regex -- matches the ESC that starts the mode change
const ALT_SCREEN_LEAVE_START_RE = /\u001b(?:\[(?:\?[0-9;]{0,64})?)?$/

function keepAltScreen(output: string): string {
  return output.replace(SCREEN_LEAVE_RE, (leave: string, modes: string | undefined) =>
    modes === undefined
      ? ATTACHED_RESET
      : modes.split(';').some((mode) => ALT_SCREEN_MODES.has(mode))
        ? `${leave}\u001b[?1049h`
        : leave
  )
}

/** Mirrors one terminal into this one until detach, process exit, a lost link or an error. */
export async function runTerminalAttach(
  client: RuntimeClient,
  terminal: string,
  readOnly: boolean
): Promise<{ outcome: TerminalAttachOutcome; refusedKeys: number; unconfirmedKeys: number }> {
  const clientId = `cli-attach-${randomUUID()}`
  const tty = new LocalTtySession()
  // The host does not report who holds the size at open, so the first typed key claims it.
  const ownership = { owning: false }
  let settled = false
  let resolveOutcome: (outcome: TerminalAttachOutcome) => void = () => {}
  const outcome = new Promise<TerminalAttachOutcome>((resolve) => {
    resolveOutcome = resolve
  })
  const connecting = new AbortController()
  let showScreen: () => void = () => {}
  const liveScreen = new Promise<void>((resolve) => {
    showScreen = resolve
  })
  const settle = (next: TerminalAttachOutcome): void => {
    settled = true
    resolveOutcome(next)
  }
  const scanner = new AttachInputScanner()
  let outputTail = ''
  const onFrame = (raw: unknown): void => {
    writeFrame(raw)
    if (!settled && process.stdout.writableLength > MAX_OUTPUT_BACKLOG_BYTES) {
      const error = new RuntimeClientError(
        'output_backlog',
        `This console fell behind ${terminal}'s output; it keeps running. Reattach to catch up.`
      )
      settle({ kind: 'error', error })
    }
  }
  const writeFrame = (raw: unknown): void => {
    const type = text(raw, 'type')
    const chunk = text(raw, 'chunk')
    if (type === 'data' && chunk !== undefined) {
      const joined = outputTail + chunk
      const written = outputTail.length
      outputTail = ALT_SCREEN_LEAVE_START_RE.exec(joined)?.[0] ?? ''
      process.stdout.write(keepAltScreen(joined).slice(written))
      scanner.observeOutput(chunk)
    } else if (type === 'scrollback') {
      outputTail = ''
      process.stdout.write('\u001b[0m\u001b[H\u001b[2J\u001b[3J')
      process.stdout.write(text(raw, 'serialized') ?? lines(raw).join('\r\n'))
      // The screen's restore sequences leave out the Kitty keyboard flags the program pushed.
      const kittyFlags = field(raw, 'kittyKeyboardFlags')
      if (typeof kittyFlags === 'number' && Number.isInteger(kittyFlags) && kittyFlags >= 0) {
        process.stdout.write(`\u001b[=${kittyFlags};1u`)
      }
      showScreen()
    } else if (type === 'fit-override-changed') {
      // Seen from this viewer, desktop-fit means its own size holds; anything else is another client's.
      ownership.owning = text(raw, 'mode') === 'desktop-fit'
    } else if (type === 'subscribed' && field(raw, 'streamId') === null) {
      settle({ kind: 'no-process' })
    } else if (type === 'end') {
      settle({ kind: 'ended' })
    }
  }
  const decoder = new StringDecoder('utf8')
  let input: TerminalAttachInput | null = null
  // Input typed before the host shows a live screen waits here; Ctrl-C or the detach keys cancel the connect.
  const early: AttachInputPart[] = []
  let heldTimer: NodeJS.Timeout | null = null
  const handleScan = (scan: AttachInputScan): void => {
    for (const part of scan.parts) {
      if (input) {
        input.push(part)
      } else if (part.kind === 'keys' && part.text.includes(CTRL_C)) {
        settle({ kind: 'cancelled' })
        return
      } else {
        early.push(part)
      }
    }
    if (scan.detach) {
      settle(input ? { kind: 'detached' } : { kind: 'cancelled' })
    } else {
      const flushAfterMs = scanner.flushAfterMs
      if (flushAfterMs !== null) {
        heldTimer = setTimeout(() => !settled && handleScan(scanner.scan('', true)), flushAfterMs)
      }
    }
  }
  const onInput = (bytes: Buffer): void => {
    // After a detach only the queued keys go out, not ones typed while they drain.
    if (settled) {
      return
    }
    if (heldTimer) {
      clearTimeout(heldTimer)
      heldTimer = null
    }
    handleScan(scanner.scan(decoder.write(bytes)))
  }
  let stream: RuntimeStream | null = null
  let resizeTimer: NodeJS.Timeout | null = null
  const onResize = (): void => {
    if (resizeTimer) {
      clearTimeout(resizeTimer)
    }
    resizeTimer = setTimeout(() => {
      stream
        ?.request('terminal.updateViewport', {
          terminal,
          client: { id: clientId, type: 'desktop' },
          viewport: localViewport()
        })
        .catch((error: unknown) => settle({ kind: 'error', error }))
    }, RESIZE_DEBOUNCE_MS)
  }
  // Before the stream opens: a paired host's first frames can arrive before the subscribe resolves.
  tty.enter()
  process.stdin.on('data', onInput)
  process.stdout.on('resize', onResize)
  try {
    const opening = openRuntimeStream(
      client,
      'terminal.subscribe',
      {
        terminal,
        client: { id: clientId, type: 'desktop' },
        viewport: localViewport(),
        // Read-only registers its size passively; interactive attach takes the size, as `screen -r` does.
        ...(readOnly ? { capabilities: { desktopViewportClaims: 1 } } : {})
      },
      { onFrame },
      connecting.signal
    )
    const opened = await Promise.race([
      opening.then(
        (value) => ({ stream: value }),
        (error: unknown) => ({ error })
      ),
      outcome.then((value) => ({ outcome: value }))
    ])
    if ('outcome' in opened) {
      // Cancelled while connecting: stop the connect, and close a stream that still wins the race.
      connecting.abort()
      void opening.then(
        (late) => late.close(),
        () => undefined
      )
      return { outcome: opened.outcome, refusedKeys: 0, unconfirmedKeys: 0 }
    }
    if ('error' in opened) {
      return { outcome: { kind: 'error', error: opened.error }, refusedKeys: 0, unconfirmedKeys: 0 }
    }
    const live = opened.stream
    stream = live
    void live.ended.then((end) =>
      settle(
        end.kind === 'error'
          ? { kind: 'error', error: end.error }
          : end.kind === 'disconnected'
            ? { kind: 'disconnected' }
            : { kind: 'detached' }
      )
    )
    // An open socket is not an attachment: keys wait for the host's first screen, and a refusal sends none.
    if ((await Promise.race([liveScreen.then(() => true), outcome.then(() => false)])) === false) {
      return { outcome: await outcome, refusedKeys: 0, unconfirmedKeys: 0 }
    }
    input = new TerminalAttachInput(
      live,
      { terminal, clientId, viewport: localViewport, readOnly, ownership },
      (error) => settle({ kind: 'error', error })
    )
    for (const part of early.splice(0)) {
      input.push(part)
    }
    const result = await outcome
    // Keys typed just before a detach still go out, within a bound; on any other end, pending keys are counted, not sent.
    await input.flush(result.kind === 'detached' ? DETACH_FLUSH_LIMIT_MS : 0)
    return {
      outcome: result,
      refusedKeys: input.refusedKeys,
      unconfirmedKeys: input.unconfirmedKeys
    }
  } finally {
    if (resizeTimer) {
      clearTimeout(resizeTimer)
    }
    if (heldTimer) {
      clearTimeout(heldTimer)
    }
    process.stdin.off('data', onInput)
    process.stdout.off('resize', onResize)
    // Closing the stream is the detach: the host drops this viewer and gives the size back.
    stream?.close()
    tty.restore()
  }
}
