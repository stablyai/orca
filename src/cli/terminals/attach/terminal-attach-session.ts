import { randomUUID } from 'node:crypto'
import { StringDecoder } from 'node:string_decoder'
import type { RuntimeClient } from '../../runtime/client'
import { openRuntimeStream } from '../../runtime/connection/runtime-stream'
import type { RuntimeStream } from '../../runtime/connection/runtime-stream-types'
import { DetachKeyScanner } from './terminal-attach-detach-keys'
import { LocalTtySession } from './local-tty-session'
import { TerminalAttachInput } from './terminal-attach-input'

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
const CTRL_C = '\u0003'

/** Mirrors one terminal into this one until detach, process exit, a lost link or an error. */
export async function runTerminalAttach(
  client: RuntimeClient,
  terminal: string,
  readOnly: boolean
): Promise<{ outcome: TerminalAttachOutcome; refusedKeys: number }> {
  const clientId = `cli-attach-${randomUUID()}`
  const tty = new LocalTtySession()
  // Interactive attach claims the size when it subscribes; read-only never does.
  const ownership = { owning: !readOnly }
  let settled = false
  let resolveOutcome: (outcome: TerminalAttachOutcome) => void = () => {}
  const outcome = new Promise<TerminalAttachOutcome>((resolve) => {
    resolveOutcome = resolve
  })
  const connecting = new AbortController()
  const settle = (next: TerminalAttachOutcome): void => {
    settled = true
    resolveOutcome(next)
  }
  const onFrame = (raw: unknown): void => {
    const type = text(raw, 'type')
    const chunk = text(raw, 'chunk')
    if (type === 'data' && chunk !== undefined) {
      process.stdout.write(chunk)
    } else if (type === 'scrollback') {
      process.stdout.write('\u001b[0m\u001b[H\u001b[2J\u001b[3J')
      process.stdout.write(text(raw, 'serialized') ?? lines(raw).join('\r\n'))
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
  const detachKeys = new DetachKeyScanner()
  let input: TerminalAttachInput | null = null
  // Keys typed while connecting wait here; Ctrl-C or the detach keys cancel the connect.
  let early = ''
  const onInput = (bytes: Buffer): void => {
    // After a detach only the queued keys go out, not ones typed while they drain.
    if (settled) {
      return
    }
    const scan = detachKeys.scan(decoder.write(bytes))
    if (input) {
      input.push(scan.forward)
    } else if (scan.forward.includes(CTRL_C)) {
      settle({ kind: 'cancelled' })
    } else {
      early += scan.forward
    }
    if (scan.detach) {
      settle(input ? { kind: 'detached' } : { kind: 'cancelled' })
    }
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
      // Cancelled while connecting: a stream that opens later is closed at once.
      void opening.then(
        (late) => late.close(),
        () => undefined
      )
      return { outcome: opened.outcome, refusedKeys: 0 }
    }
    if ('error' in opened) {
      return { outcome: { kind: 'error', error: opened.error }, refusedKeys: 0 }
    }
    const live = opened.stream
    stream = live
    input = new TerminalAttachInput(
      live,
      { terminal, clientId, viewport: localViewport, readOnly, ownership },
      (error) => settle({ kind: 'error', error })
    )
    input.push(early)
    void live.ended.then((end) =>
      settle(
        end.kind === 'error'
          ? { kind: 'error', error: end.error }
          : end.kind === 'disconnected'
            ? { kind: 'disconnected' }
            : { kind: 'detached' }
      )
    )
    const result = await outcome
    if (result.kind === 'detached') {
      // Keys typed just before the detach still go out, within a bound.
      await input.flush(DETACH_FLUSH_LIMIT_MS)
    }
    return { outcome: result, refusedKeys: input.refusedKeys }
  } finally {
    if (resizeTimer) {
      clearTimeout(resizeTimer)
    }
    process.stdin.off('data', onInput)
    process.stdout.off('resize', onResize)
    // Closing the stream is the detach: the host drops this viewer and gives the size back.
    stream?.close()
    tty.restore()
  }
}
