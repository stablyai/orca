import type { IDisposable, Terminal } from '@xterm/xterm'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'
import {
  captureTerminalImeCompositionOrigin,
  readTerminalTextBeforeCursor,
  textareaStalenessAfterKey,
  resolveRecomposedCommitInput,
  type TerminalImeCompositionOrigin
} from './terminal-ime-recomposed-commit'

export const XTERM_COMPOSITION_SESSION_START_EVENT = 'xterm-composition-session-start'
export const XTERM_COMPOSITION_SESSION_END_EVENT = 'xterm-composition-session-end'

export type TerminalImeCompositionSessionDetail = {
  id: number
  data?: string
  dataPendingReconciliation?: boolean
}

type CapturedCompositionSession = {
  ptyId: string | null
  origin: TerminalImeCompositionOrigin | null
}

export type TerminalImeCompositionSessionSnapshot = ReadonlySet<number>

// Count owners per session: overlapping routes must release independently, and waits must distinguish captured sessions from later ones.
const pendingCompositionSessionCountsByElement = new WeakMap<HTMLElement, Map<number, number>>()

function addPendingCompositionSession(terminalElement: HTMLElement, sessionId: number): void {
  const sessionCounts = pendingCompositionSessionCountsByElement.get(terminalElement) ?? new Map()
  sessionCounts.set(sessionId, (sessionCounts.get(sessionId) ?? 0) + 1)
  pendingCompositionSessionCountsByElement.set(terminalElement, sessionCounts)
}

function removePendingCompositionSession(terminalElement: HTMLElement, sessionId: number): void {
  const sessionCounts = pendingCompositionSessionCountsByElement.get(terminalElement)
  const count = sessionCounts?.get(sessionId)
  if (!sessionCounts || count === undefined) {
    return
  }
  if (count > 1) {
    sessionCounts.set(sessionId, count - 1)
  } else {
    sessionCounts.delete(sessionId)
  }
  if (!sessionCounts.size) {
    pendingCompositionSessionCountsByElement.delete(terminalElement)
  }
}

export function capturePendingTerminalImeCompositionSessions(
  terminalElement: HTMLElement | null | undefined
): TerminalImeCompositionSessionSnapshot {
  if (!terminalElement) {
    return new Set()
  }
  return new Set(pendingCompositionSessionCountsByElement.get(terminalElement)?.keys())
}

/** With a snapshot, only the sessions it captured count as pending. */
export function hasPendingTerminalImeComposition(
  terminalElement: HTMLElement | null | undefined,
  snapshot?: TerminalImeCompositionSessionSnapshot
): boolean {
  if (!terminalElement) {
    return false
  }
  const sessionCounts = pendingCompositionSessionCountsByElement.get(terminalElement)
  if (!sessionCounts) {
    return false
  }
  if (!snapshot) {
    return true
  }
  for (const sessionId of snapshot) {
    if (sessionCounts.has(sessionId)) {
      return true
    }
  }
  return false
}

export function readTerminalImeCompositionSessionDetail(
  event: Event
): TerminalImeCompositionSessionDetail | null {
  if (!(event instanceof CustomEvent)) {
    return null
  }
  const detail = event.detail as Partial<TerminalImeCompositionSessionDetail> | null
  if (!detail) {
    return null
  }
  const id = detail.id
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) {
    return null
  }
  return {
    id,
    data: typeof detail.data === 'string' ? detail.data : undefined,
    dataPendingReconciliation: detail.dataPendingReconciliation === true
  }
}

export function installTerminalImeCompositionRoute(args: {
  terminalElement: HTMLElement | null | undefined
  terminal: Pick<Terminal, 'input' | 'buffer'>
  capturedTransport: Pick<PtyTransport, 'getPtyId'>
  getCurrentTransport: () => Pick<PtyTransport, 'getPtyId'> | undefined
}): IDisposable {
  const terminalElement = args.terminalElement
  const sessions = new Map<number, CapturedCompositionSession>()
  let disposed = false
  // Only Android keyboards recompose committed words; other platforms' IME layers rewrite the textarea themselves.
  const tracksRecomposition = /Android/.test(navigator.userAgent)

  if (
    !terminalElement ||
    typeof terminalElement.addEventListener !== 'function' ||
    typeof terminalElement.removeEventListener !== 'function'
  ) {
    return { dispose: () => undefined }
  }

  let textareaStale = false
  let latestSessionId = 0
  const onKeyDown = (event: Event): void => {
    if (event instanceof KeyboardEvent) {
      textareaStale = textareaStalenessAfterKey(event) ?? textareaStale
    }
  }

  const onSessionStart = (event: Event): void => {
    const detail = readTerminalImeCompositionSessionDetail(event)
    if (!detail || disposed) {
      return
    }
    if (!sessions.has(detail.id)) {
      addPendingCompositionSession(terminalElement, detail.id)
    }
    latestSessionId = Math.max(latestSessionId, detail.id)
    sessions.set(detail.id, {
      ptyId: args.capturedTransport.getPtyId(),
      origin:
        tracksRecomposition && !textareaStale
          ? captureTerminalImeCompositionOrigin(event.target)
          : null
    })
  }

  const onSessionEnd = (event: Event): void => {
    const detail = readTerminalImeCompositionSessionDetail(event)
    if (!detail) {
      return
    }
    const captured = sessions.get(detail.id)
    if (!captured) {
      // Installed mid-composition: xterm still owns this commit because the route never saw its start.
      return
    }
    // Owned, so xterm stands down even on the drop paths below: that drop is this route's call.
    event.preventDefault()
    sessions.delete(detail.id)
    removePendingCompositionSession(terminalElement, detail.id)
    // A newer composition already writes into the textarea, so it no longer shows this commit alone.
    const committedValue =
      event.target instanceof HTMLTextAreaElement && latestSessionId === detail.id
        ? event.target.value
        : null
    const data =
      // Escape mid-composition marks the textarea stale too, so a cancelled rewrite stays cancelled.
      (captured.origin &&
        !textareaStale &&
        committedValue !== null &&
        resolveRecomposedCommitInput(
          captured.origin,
          committedValue,
          readTerminalTextBeforeCursor(args.terminal),
          detail.data ?? ''
        )) ||
      detail.data
    if (
      disposed ||
      detail.dataPendingReconciliation ||
      !data ||
      captured.ptyId === null ||
      args.getCurrentTransport() !== args.capturedTransport ||
      args.capturedTransport.getPtyId() !== captured.ptyId
    ) {
      return
    }
    args.terminal.input(data)
  }

  terminalElement.addEventListener(XTERM_COMPOSITION_SESSION_START_EVENT, onSessionStart)
  if (tracksRecomposition) {
    terminalElement.addEventListener('keydown', onKeyDown, true)
  }
  terminalElement.addEventListener(XTERM_COMPOSITION_SESSION_END_EVENT, onSessionEnd)

  return {
    dispose: () => {
      disposed = true
      for (const sessionId of sessions.keys()) {
        removePendingCompositionSession(terminalElement, sessionId)
      }
      sessions.clear()
      terminalElement.removeEventListener(XTERM_COMPOSITION_SESSION_START_EVENT, onSessionStart)
      terminalElement.removeEventListener('keydown', onKeyDown, true)
      terminalElement.removeEventListener(XTERM_COMPOSITION_SESSION_END_EVENT, onSessionEnd)
    }
  }
}
