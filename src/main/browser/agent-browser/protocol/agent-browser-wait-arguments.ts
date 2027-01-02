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
const ELEMENT_STATES = ['visible', 'hidden', 'attached', 'detached']

// agent-browser takes any function or promise as truthy, so call a function written in the
// condition and wait for a promise to settle. A plain promise without a value, such as a delay,
// is met once it settles.
function waitCondition(js: string): string {
  const expression = js.trim().replace(/;+$/, '')
  return `((evaluate) => {
    const key = Symbol.for('orca-wait-${randomUUID()}');
    const last = window[key];
    if (last?.met) return true;
    if (last?.pending) return false;
    const value = evaluate();
    const written = typeof value === 'function' && ${JSON.stringify(expression)}.includes(String(value));
    const answer = written ? value() : value;
    if (typeof answer?.then !== 'function') return written ? !!answer : answer;
    const look = (window[key] = { pending: true, met: false });
    const settle = (met) => { look.pending = false; look.met = met; };
    answer.then((settled) => settle(!!settled || (!written && settled === undefined)), () => settle(false));
    return false;
  })(() => (${expression}\n))`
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

/**
 * agent-browser checks one condition per wait and ignores the rest, so each needs its own wait.
 * Refuses bad values here, before the first wait runs.
 */
export function splitAgentBrowserWait(options: AgentBrowserWaitOptions): AgentBrowserWaitOptions[] {
  const { url, load, selector, state, text, fn } = options
  const conditions: AgentBrowserWaitOptions[] = [{ url }, { load }, { selector }, { text }, { fn }]
  const waits = conditions.filter((condition) => !isBrowserWaitPause(condition))
  if (waits.length === 0) {
    return [options]
  }
  assertAgentBrowserOperands('Wait conditions', [selector, text, url, load, fn, state])
  // agent-browser waits for `load` when it does not know the state.
  if (load && !LOAD_STATES.includes(load.toLowerCase())) {
    throw new BrowserError(
      'invalid_argument',
      `Unknown load state "${load}". Use ${LOAD_STATES.join(', ')}.`
    )
  }
  if (waits.length === 1) {
    return [options]
  }
  if (state && !ELEMENT_STATES.includes(state)) {
    throw new BrowserError(
      'invalid_argument',
      `Unknown element state "${state}". Use ${ELEMENT_STATES.join(', ')}.`
    )
  }
  // Without a selector, agent-browser itself refuses the state.
  return waits.map((wait) => (wait.selector || !selector ? { ...wait, state } : wait))
}

/** Takes a wait from `splitAgentBrowserWait`, which checks its values. */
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
  const args = ['wait']
  if (options.selector) {
    args.push(options.selector)
  }
  for (const [value, flag] of [
    [options.text, '--text'],
    [options.url, '--url'],
    [options.load?.toLowerCase(), '--load'],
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
