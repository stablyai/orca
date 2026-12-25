import type { ClaudeControlQuery } from './claude-agent-sdk-control-requests'

export type ClaudeTaskTarget = (immediate: boolean) => string

/**
 * The pinned SDK can defer a serialized stop_task behind either of two startup gates.
 * Even initializationResult() can resolve before the held writes drain. Neither field
 * is public, so decline reviewed stops if a new SDK no longer exposes both signals.
 */
export function canStopImmediately(query: ClaudeControlQuery): boolean {
  if ('immediateTaskStops' in query && query.immediateTaskStops === true) {
    return true
  }
  return (
    'initializeHasBeenWritten' in query &&
    query.initializeHasBeenWritten === true &&
    'promptHold' in query &&
    query.promptHold === undefined
  )
}
