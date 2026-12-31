import { randomUUID } from 'node:crypto'
import { BrowserError } from '../../browser-error'
import { assertAgentBrowserOperands } from './agent-browser-operands'
import {
  BROWSER_WAIT_DEFAULT_TIMEOUT_MS,
  isBrowserWaitPause
} from '#shared/browser/automation/browser-wait-timeout'
import { AGENT_BROWSER_EXEC_TIMEOUT_MS } from '../helper-process/agent-browser-exec-options'

// Lets agent-browser report its own wait timeout before Orca kills the process.
const WAIT_PROCESS_TIMEOUT_GRACE_MS = 5_000

const LOAD_STATES = ['load', 'domcontentloaded', 'networkidle']

/**
 * agent-browser looks again and again until the expression is truthy, which every function and every
 * promise is. So a function is called, and a promise counts with the answer it gave since the last look.
 */
function waitCondition(js: string): string {
  const expression = js.trim().replace(/;+$/, '')
  return `((value) => {
    const answer = typeof value === 'function' ? value() : value;
    if (typeof answer?.then !== 'function') return answer;
    const key = Symbol.for('orca-wait-${randomUUID()}');
    const last = window[key];
    answer.then((settled) => { window[key] = settled; }, () => {});
    return last;
  })((${expression}\n))`
}

export type AgentBrowserWaitOptions = {
  selector?: string
  timeout?: number
  text?: string
  url?: string
  load?: string
  fn?: string
  state?: string
}

export function agentBrowserWaitArguments(options: AgentBrowserWaitOptions): {
  args: string[]
  conditionTimeoutMs?: number
  processTimeoutMs?: number
} {
  if (isBrowserWaitPause(options)) {
    if (options.timeout == null) {
      return { args: ['wait'] }
    }
    return {
      args: ['wait', String(options.timeout)],
      // Why: a short pause on a cold session also pays for daemon startup, so keep the default floor.
      processTimeoutMs: Math.max(
        options.timeout + WAIT_PROCESS_TIMEOUT_GRACE_MS,
        AGENT_BROWSER_EXEC_TIMEOUT_MS
      )
    }
  }
  const { selector, text, url, load, fn, state } = options
  assertAgentBrowserOperands('Wait conditions', [selector, text, url, load, fn, state])
  if (load && !LOAD_STATES.includes(load)) {
    // agent-browser answers at once for a state that it does not know.
    throw new BrowserError(
      'invalid_argument',
      `Unknown load state "${load}". Use ${LOAD_STATES.join(', ')}.`
    )
  }
  const args = ['wait']
  if (options.selector) {
    args.push(options.selector)
  }
  for (const [value, flag] of [
    [options.text, '--text'],
    [options.url, '--url'],
    [options.load, '--load'],
    [options.fn && waitCondition(options.fn), '--fn'],
    [options.state === 'visible' ? undefined : options.state, '--state']
  ] as const) {
    if (value) {
      args.push(flag, value)
    }
  }
  // Why: without --timeout agent-browser stops at its own default, whatever Orca was asked for.
  const conditionTimeoutMs = options.timeout ?? BROWSER_WAIT_DEFAULT_TIMEOUT_MS
  args.push('--timeout', String(conditionTimeoutMs))
  return {
    args,
    conditionTimeoutMs,
    processTimeoutMs: conditionTimeoutMs + WAIT_PROCESS_TIMEOUT_GRACE_MS
  }
}
