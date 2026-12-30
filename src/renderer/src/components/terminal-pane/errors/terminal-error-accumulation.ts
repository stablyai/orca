import { flattenRetainedSlice } from '../../../../../shared/text/flatten-retained-slice'
import { isTerminalResourceLimitError } from '../../../../../shared/terminal/pty/lifecycle/terminal-spawn-resource-error'
import {
  findDataAccountRefusal,
  type DataAccountRefusal
} from '#shared/agent-launch/environment/managed-data-account-resume'
import { withoutTerminalHostCapCounts } from '../../../../../shared/terminal/pty/lifecycle/terminal-host-cap-refusal'
import {
  isSshReconnectOwnedTerminalError,
  type TerminalPaneErrorCode,
  type TerminalPaneErrorOptions
} from './terminal-error-display'

// Legacy tab messages render as newline-joined text and need whole-run dedup; pane errors stay separate until render.
function containsWholeLineRun(accumulated: string, message: string): boolean {
  return (
    accumulated === message ||
    accumulated.startsWith(`${message}\n`) ||
    accumulated.endsWith(`\n${message}`) ||
    accumulated.includes(`\n${message}\n`)
  )
}

type PaneTerminalError = {
  message: string
  /** Belongs to one start attempt: whatever the terminal does next replaces it. */
  accountRefusal?: DataAccountRefusal
  resourceLimit: boolean
  code?: TerminalPaneErrorCode
}
export type TerminalErrorsByPaneId = Record<number, readonly PaneTerminalError[]>
type TerminalErrorSurface = {
  error: string
  resourceLimit: boolean
  sshReconnectOwned: boolean
  accountRefusal: DataAccountRefusal | null
}
const MAX_TERMINAL_ERRORS_PER_PANE = 8
export const MAX_TERMINAL_ERROR_LINES = 24
export const MAX_TERMINAL_ERROR_CHARS = 4_000

export function boundTerminalErrorSurface(
  surface: string,
  maxLines: number = MAX_TERMINAL_ERROR_LINES,
  maxChars: number = MAX_TERMINAL_ERROR_CHARS
): string {
  const lines = surface.split('\n')
  let bounded = lines.length > maxLines ? lines.slice(-maxLines).join('\n') : surface
  if (bounded.length <= maxChars) {
    return flattenRetainedSlice(bounded)
  }
  const suffix = bounded.slice(-maxChars)
  const firstNewline = suffix.indexOf('\n')
  bounded = firstNewline === -1 ? suffix : suffix.slice(firstNewline + 1) || suffix
  return flattenRetainedSlice(bounded)
}

export function appendPaneTerminalError(
  errorsByPaneId: TerminalErrorsByPaneId,
  paneId: number,
  message: string,
  options?: TerminalPaneErrorOptions
): TerminalErrorsByPaneId {
  const resourceLimit = isTerminalResourceLimitError(message)
  const code = options?.code
  // Refusals differing only in the cap's counts are one error.
  const boundedMessage = boundTerminalErrorSurface(withoutTerminalHostCapCounts(message))
  const accountRefusal = findDataAccountRefusal(message)
  const settled = clearPaneAccountRefusal(errorsByPaneId, paneId)
  const current = settled[paneId] ?? []
  if (
    current.some(
      (entry) =>
        entry.resourceLimit === resourceLimit &&
        entry.code === code &&
        (entry.message === boundedMessage ||
          (!boundedMessage.includes('\n') && containsWholeLineRun(entry.message, boundedMessage)))
    )
  ) {
    return settled
  }
  // A refusal is always the last entry, so the same one again changes nothing.
  if (accountRefusal && errorsByPaneId[paneId]?.at(-1)?.message === boundedMessage) {
    return errorsByPaneId
  }
  return {
    ...settled,
    [paneId]: [
      ...current.slice(-(MAX_TERMINAL_ERRORS_PER_PANE - 1)),
      {
        message: boundedMessage,
        resourceLimit,
        ...(code ? { code } : {}),
        ...(accountRefusal ? { accountRefusal } : {})
      }
    ]
  }
}

/** The terminal started, or something newer happened to it; its other errors stay. */
export function clearPaneAccountRefusal(
  errorsByPaneId: TerminalErrorsByPaneId,
  paneId: number
): TerminalErrorsByPaneId {
  const current = errorsByPaneId[paneId]
  const kept = current?.filter((entry) => !entry.accountRefusal)
  if (!current || !kept || kept.length === current.length) {
    return errorsByPaneId
  }
  const next = { ...errorsByPaneId, [paneId]: kept }
  if (kept.length === 0) {
    delete next[paneId]
  }
  return next
}

export function clearPaneTerminalError(
  errorsByPaneId: TerminalErrorsByPaneId,
  paneId: number,
  message?: string
): TerminalErrorsByPaneId {
  const current = errorsByPaneId[paneId]
  if (!current) {
    return errorsByPaneId
  }
  const boundedMessage =
    message === undefined
      ? undefined
      : boundTerminalErrorSurface(withoutTerminalHostCapCounts(message))
  const resourceLimit = message === undefined ? undefined : isTerminalResourceLimitError(message)
  const kept =
    boundedMessage === undefined
      ? []
      : current.filter(
          (entry) => entry.message !== boundedMessage || entry.resourceLimit !== resourceLimit
        )
  if (kept.length === current.length) {
    return errorsByPaneId
  }
  const next = { ...errorsByPaneId }
  if (kept.length === 0) {
    delete next[paneId]
  } else {
    next[paneId] = kept
  }
  return next
}

export function mapPaneTerminalErrors(
  errorsByPaneId: TerminalErrorsByPaneId,
  mapMessage: (message: string, code?: TerminalPaneErrorCode) => string | null
): TerminalErrorsByPaneId {
  let next = errorsByPaneId
  for (const [rawPaneId, messages] of Object.entries(errorsByPaneId)) {
    const paneId = Number(rawPaneId)
    const mapped = messages.flatMap((entry) => {
      const message = mapMessage(entry.message, entry.code)
      return message === null ? [] : [message === entry.message ? entry : { ...entry, message }]
    })
    if (
      mapped.length === messages.length &&
      mapped.every((message, index) => message === messages[index])
    ) {
      continue
    }
    if (next === errorsByPaneId) {
      next = { ...errorsByPaneId }
    }
    if (mapped.length === 0) {
      delete next[paneId]
    } else {
      next[paneId] = mapped
    }
  }
  return next
}

export function terminalErrorForPane(
  tabError: string | null,
  errorsByPaneId: TerminalErrorsByPaneId,
  paneId: number | null
): TerminalErrorSurface | null {
  const messages = paneId === null ? undefined : errorsByPaneId[paneId]
  // Legacy tab errors have already lost their event boundaries.
  const resourceLimit =
    !tabError &&
    messages !== undefined &&
    messages.length > 0 &&
    messages.every((entry) => entry.resourceLimit)
  const sshReconnectOwned =
    !tabError &&
    messages !== undefined &&
    messages.length > 0 &&
    messages.every((entry) => isSshReconnectOwnedTerminalError(entry.message, entry.code))
  const paneError = messages?.map((entry) => entry.message).join('\n') || null
  const error = paneError
    ? tabError
      ? appendTerminalErrorMessage(tabError, paneError)
      : boundTerminalErrorSurface(paneError)
    : tabError
  const accountRefusal = messages?.at(-1)?.accountRefusal ?? null
  return error ? { error, resourceLimit, sshReconnectOwned, accountRefusal } : null
}

export function appendTerminalErrorMessage(accumulated: string | null, message: string): string {
  if (!accumulated) {
    return boundTerminalErrorSurface(message)
  }
  return containsWholeLineRun(accumulated, message)
    ? accumulated
    : boundTerminalErrorSurface(`${accumulated}\n${message}`)
}
