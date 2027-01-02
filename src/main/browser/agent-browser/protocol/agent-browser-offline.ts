import { setImmediate } from 'node:timers/promises'
import { BrowserError } from '../../browser-error'
import { UnreadableAgentBrowserReply } from './agent-browser-batch-command'
import {
  BATCH_OPTIONS,
  parseBatchStepTokens
} from '../observation/agent-browser-passthrough-frame-scope'
import { isPlainRecord } from '#shared/validation/plain-record'

export type AgentBrowserOfflineState = boolean | 'unknown'

export function agentBrowserOfflineCommand(
  state: unknown,
  offline: AgentBrowserOfflineState = false
): string[] {
  if (state == null && offline === 'unknown') {
    throw new BrowserError(
      'browser_error',
      'Offline mode is unknown. Run orca set offline --state on or --state off.'
    )
  }
  if (state == null) {
    return ['set', 'offline', offline ? 'off' : 'on']
  }
  // Why: agent-browser goes offline for every value but lowercase `off` or `false`.
  const value = String(state).toLowerCase()
  if (value === 'on' || value === 'true') {
    return ['set', 'offline', 'on']
  }
  if (value === 'off' || value === 'false') {
    return ['set', 'offline', 'off']
  }
  throw new BrowserError(
    'invalid_argument',
    `Unsupported --state: ${String(state)} (expected on or off)`
  )
}

function isOfflineWrite(tokens: readonly unknown[]): boolean {
  return tokens[0] === 'set' && tokens[1] === 'offline'
}

function lostReply(message: unknown): boolean {
  return (
    typeof message === 'string' &&
    (message.startsWith('Browser command timed out') ||
      message.startsWith('CDP command timed out:') ||
      message.includes('the command reached the daemon but no response came back'))
  )
}

export function unconfirmedAgentBrowserReply(error: unknown): boolean {
  return (
    error instanceof BrowserError &&
    (error instanceof UnreadableAgentBrowserReply ||
      error.code === 'browser_timeout' ||
      lostReply(error.message))
  )
}

export function unconfirmedBatchStep(step: Record<string, unknown>): boolean {
  return step.code === 'outcome_unknown' || lostReply(step.error)
}

async function containsOfflineWrite(
  args: readonly string[],
  indexes?: ReadonlySet<number>
): Promise<boolean> {
  if (args[0] !== 'batch') {
    return isOfflineWrite(args)
  }
  // With --omit-command the helper identifies a step by index, excluding batch flags.
  let step = 0
  for (let i = 1; i < args.length; i++) {
    if (i % 1024 === 0) {
      await setImmediate()
    }
    const command = args[i] ?? ''
    if (BATCH_OPTIONS.has(command)) {
      continue
    }
    if ((!indexes || indexes.has(step)) && isOfflineWrite(parseBatchStepTokens(command))) {
      return true
    }
    step++
  }
  return false
}

// Discard the cached mode only if a write may have applied without an acknowledgement.
export async function unconfirmedOfflineWrite(
  args: readonly string[],
  error: unknown
): Promise<boolean> {
  return unconfirmedAgentBrowserReply(error) && containsOfflineWrite(args)
}

// Read the helper's acknowledgement. navigator.onLine also reflects host connectivity.
export async function agentBrowserOfflineChange(
  args: readonly string[],
  result: unknown,
  firstCurrentStep = 0
): Promise<AgentBrowserOfflineState | undefined> {
  if (args[0] === 'set' && args[1] === 'offline') {
    return isPlainRecord(result) && typeof result.offline === 'boolean' ? result.offline : undefined
  }
  if (args[0] !== 'batch' || !Array.isArray(result)) {
    return undefined
  }
  // Only lost replies after the last acknowledged write can make its result uncertain.
  let acknowledged: boolean | undefined
  let uncertain: Set<number> | undefined
  for (let i = result.length - 1; i >= firstCurrentStep; i--) {
    if ((result.length - i) % 1024 === 0) {
      await setImmediate()
    }
    const step: unknown = result[i]
    if (!isPlainRecord(step)) {
      continue
    }
    if (
      step.success === true &&
      isPlainRecord(step.result) &&
      typeof step.result.offline === 'boolean'
    ) {
      acknowledged = step.result.offline
      break
    }
    if (unconfirmedBatchStep(step)) {
      if (Array.isArray(step.command)) {
        if (isOfflineWrite(step.command)) {
          return 'unknown'
        }
      } else {
        uncertain ??= new Set()
        uncertain.add(typeof step.index === 'number' ? step.index : i)
      }
    }
  }
  return uncertain && (await containsOfflineWrite(args, uncertain)) ? 'unknown' : acknowledged
}
