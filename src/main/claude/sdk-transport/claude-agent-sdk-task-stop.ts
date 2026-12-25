import type { Writable } from 'node:stream'
import { providerInputReady } from '../../provider-process/provider-input-readiness'
import type { RelayedProviderInput } from '../../provider-relay/relayed-provider-input'
import type {
  ClaudeControlOptions,
  ClaudeControlQuery,
  RunControl
} from './claude-agent-sdk-control-requests'

type ClaudeTaskTarget = () => string

/**
 * The pinned SDK can defer a serialized stop_task behind either of two startup gates.
 * Even initializationResult() can resolve before the held writes drain. Neither field
 * is public, so decline reviewed stops if a new SDK no longer exposes both signals.
 */
function canStopImmediately(query: ClaudeControlQuery, transport: ClaudeTaskTransport): boolean {
  if ('immediateTaskStops' in query && query.immediateTaskStops === true) {
    return !!transport.input
  }
  return (
    'initializeHasBeenWritten' in query &&
    query.initializeHasBeenWritten === true &&
    'promptHold' in query &&
    query.promptHold === undefined
  )
}

export type ClaudeTaskTransport = (
  | { direct: Writable; input?: never }
  | { input: RelayedProviderInput; direct?: never }
) & { standIn?: Writable }

export type ClaudeStopTask = (
  target: ClaudeTaskTarget,
  options?: ClaudeControlOptions & { reviewed?: true }
) => Promise<void>

export function createClaudeTaskStop(
  run: RunControl,
  transport?: ClaudeTaskTransport
): ClaudeStopTask {
  return (target, options) =>
    run(
      'stop_task',
      (q) => dispatchClaudeTaskStop(q, target, !!options?.reviewed, transport),
      options?.timeoutMs
    )
}

function dispatchClaudeTaskStop(
  query: ClaudeControlQuery,
  target: ClaudeTaskTarget,
  reviewed: boolean,
  transport?: ClaudeTaskTransport
): Promise<void> {
  if (!reviewed) {
    return query.stopTask(target())
  }
  if (!transport || !canStopImmediately(query, transport)) {
    throw new Error('Claude cannot send this stop yet')
  }
  const id = target()
  if (transport.standIn && !providerInputReady(transport.standIn)) {
    throw new Error('Claude spawn input is busy')
  }
  if (transport.direct) {
    if (!providerInputReady(transport.direct)) {
      throw new Error('Claude input is not ready for immediate control')
    }
    return query.stopTask(id)
  }
  return transport.input.writeControlNow(
    () => {
      if (target() !== id) {
        throw new Error('The reviewed Claude command changed')
      }
    },
    () => query.stopTask(id)
  )
}
