import type { RelayedProviderInput } from '../../provider-relay/relayed-provider-input'
import type {
  ClaudeControlOptions,
  ClaudeControlQuery,
  RunControl
} from './claude-agent-sdk-control-requests'

type ClaudeTaskTarget = (immediate: boolean) => string

/**
 * The pinned SDK can defer a serialized stop_task behind either of two startup gates.
 * Even initializationResult() can resolve before the held writes drain. Neither field
 * is public, so decline reviewed stops if a new SDK no longer exposes both signals.
 */
function canStopImmediately(query: ClaudeControlQuery, relay?: ClaudeTaskRelay): boolean {
  if ('immediateTaskStops' in query && query.immediateTaskStops === true) {
    return !!relay
  }
  return (
    'initializeHasBeenWritten' in query &&
    query.initializeHasBeenWritten === true &&
    'promptHold' in query &&
    query.promptHold === undefined
  )
}

export type ClaudeTaskRelay = {
  input: RelayedProviderInput
  /** An SDK spawn stand-in can itself have buffered input before the relay. */
  ready?: () => boolean
}

export type ClaudeStopTask = (
  target: ClaudeTaskTarget,
  options?: ClaudeControlOptions & { reviewed?: true }
) => Promise<void>

export function createClaudeTaskStop(run: RunControl, relay?: ClaudeTaskRelay): ClaudeStopTask {
  return (target, options) =>
    run(
      'stop_task',
      (q) => dispatchClaudeTaskStop(q, target, !!options?.reviewed, relay),
      options?.timeoutMs
    )
}

function dispatchClaudeTaskStop(
  query: ClaudeControlQuery,
  target: ClaudeTaskTarget,
  reviewed: boolean,
  relay?: ClaudeTaskRelay
): Promise<void> {
  const id = target(canStopImmediately(query, relay) && (relay?.ready?.() ?? true))
  if (!reviewed || !relay) {
    return query.stopTask(id)
  }
  return relay.input.writeControlNow(
    () => {
      if (target(true) !== id) {
        throw new Error('The reviewed Claude command changed')
      }
    },
    () => query.stopTask(id)
  )
}
