// Signs agy itself in from Orca: `agy login --no-browser` (`agy acp --login` on an agy without it)
// on this host prints Google's link, which only the starting client sees, and reads back the code
// that client pastes, then may ask for a plan. One flow per host. Its login is agy's own
// Google login, the one terminal agy and Antigravity chats on agy's login use.

import { agyPlanPrompt } from '../login/agy-plan-prompt'
import { waitForAgyLoginExit } from '../login/agy-login-exit'
import { randomUUID } from 'node:crypto'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { spawnProcess } from '@orca/process-host'
import { agyOpensHostBrowser } from './antigravity-chat-credential'
import {
  antigravityChatSignIn,
  readAntigravityChatSignInStatus,
  type AntigravityChatSignInHost,
  type AgyInvocation
} from './antigravity-chat-account'
export {
  type AntigravityChatSignInHost,
  readAntigravityChatSignInStatus,
  subscribeAntigravityChatSignIn
} from './antigravity-chat-account'
import type * as accountTypes from '#shared/agent-accounts/antigravity/antigravity-account-types'
import * as signInFailure from '../login/antigravity-sign-in-failure'
import { agyLoginAnswer, agyLoginLink } from '../login/antigravity-sign-in-url'
import { HOST_COPY } from '#shared/host-copy/host-copy'
import * as reasons from '../../telemetry/sign-in-failure'
import * as signInTelemetry from '../../telemetry/account-sign-in-telemetry'
import { onHostShutdown, trackPendingSignIn } from '../../host/host-shutdown-state'

// Google's sign-in page stays usable about this long.
const FLOW_DEADLINE_MS = 300_000
const PLAN_INPUT_MS = 60_000
const OUTPUT_TAIL_CHARS = 4_000
const NOT_ACTIVE = 'This sign-in is no longer active in this client.'

type Phase = accountTypes.AntigravityChatSignInState['phase']
type Flow = {
  committing?: boolean
  target: string
  id: string
  owner: string
  intent: accountTypes.AntigravityChatSignInIntent
  ended: AbortController
  done: Promise<void>
  attempt: ReturnType<typeof signInTelemetry.createSignInAttempt>
  reason?: reasons.SignInReason
  refused?: boolean
  plan?: signInFailure.PlanResponse
  link?: string
  hostOpenedBrowser?: boolean
  agy?: ChildProcessWithoutNullStreams
  invocation?: AgyInvocation
  answered?: boolean
}

let active: Flow | null = null
let automaticWrite = false
export function reserveAntigravityAutomaticLoginWrite(): (() => void) | undefined {
  if (active || automaticWrite) {
    return
  }
  automaticWrite = true
  return () => void (automaticWrite = false)
}

/** While a sign-in runs, agy's slot may hold a login Orca hasn't saved yet. */
export const antigravitySignInHoldsNativeLogin = (): boolean => active !== null

/** Settles once the running sign-in lets go of agy's login, after its `signedIn` work. */
export const antigravitySignInReleased = (): Promise<void> | null => active?.done ?? null

const settled = (phase: Phase): boolean =>
  phase !== 'starting' && phase !== 'waiting' && phase !== 'verifying'
const running = (current: Flow | null): current is Flow => {
  const shown = antigravityChatSignIn.get().value.flow
  return current !== null && shown?.flowId === current.id && !settled(shown.phase)
}

function publish(
  current: Flow,
  next: Omit<accountTypes.AntigravityChatSignInState, 'flowId'>,
  auth?: accountTypes.AntigravityChatAuth,
  outcome?: signInTelemetry.SignInOutcome
): void {
  const { value } = antigravityChatSignIn.get()
  if (current.committing && (next.phase === 'expired' || next.phase === 'cancelled')) {
    return
  }
  const shown = value.flow
  if (shown?.flowId === current.id && !settled(shown.phase)) {
    const flow = { ...next, flowId: current.id, owner: current.owner, intent: current.intent }
    antigravityChatSignIn.set({ ...value, auth: auth ?? value.auth, flow })
  }
  if (settled(next.phase)) {
    current.attempt.finish(outcome, current.reason, current.plan === 'single')
    current.ended.abort()
  }
}

export function startAntigravityChatSignIn(
  host: AntigravityChatSignInHost,
  owner: string,
  intent: accountTypes.AntigravityChatSignInIntent = 'signIn',
  signInAgain = false
): accountTypes.AntigravityChatSignInStartResult {
  if (automaticWrite) {
    throw new Error('Antigravity is switching accounts. Try signing in again in a moment.')
  }
  const target = JSON.stringify([intent, host.profile?.userDataDir, host.profile?.account?.id])
  if (active) {
    if (active.owner !== owner) {
      throw new Error('Antigravity sign-in is already in progress in another client.')
    }
    if (active.target !== target) {
      throw new Error('Another Antigravity sign-in is in progress.')
    }
    if (!running(active)) {
      throw new Error('The last Antigravity sign-in is still stopping. Try again in a moment.')
    }
    return { flowId: active.id, status: readAntigravityChatSignInStatus(owner) }
  }
  const kind = host.profile?.account || signInAgain ? 'sign_in_again' : 'add'
  const current: Flow = {
    id: randomUUID(),
    target,
    owner,
    intent,
    ended: new AbortController(),
    done: Promise.resolve(),
    attempt: signInTelemetry.createSignInAttempt('antigravity', kind, 'pasted_code', 'local')
  }
  active = current
  const { value } = antigravityChatSignIn.get()
  antigravityChatSignIn.set({
    ...value,
    flow: { flowId: current.id, owner, intent, phase: 'starting' }
  })
  current.done = trackPendingSignIn(runFlow(current, host))
  return { flowId: current.id, status: readAntigravityChatSignInStatus(owner) }
}

async function runFlow(current: Flow, host: AntigravityChatSignInHost): Promise<void> {
  const expire = () => publish(current, { phase: 'expired' }, undefined, 'timeout')
  const deadline = setTimeout(expire, FLOW_DEADLINE_MS)
  const unsubShutdown = onHostShutdown(() => {
    if (running(current)) {
      publish(current, { phase: 'cancelled' }, undefined, 'cancelled')
    }
  })
  let signedIn = false
  try {
    const failure = await logIn(current, host)
    if (failure === null) {
      if (!host.profile && host.beforeSignedIn?.(current.invocation) === false) {
        publish(current, { phase: 'cancelled' })
      } else {
        signedIn = true
        publish(current, { phase: 'signedIn' }, host.profile ? undefined : 'signedIn')
        clearTimeout(deadline)
        await host.signedIn(current.intent)
        current.attempt.finish('ok', undefined, current.plan === 'single')
      }
    } else if (!current.ended.signal.aborted) {
      const outcome = current.refused ? 'refused' : 'error'
      publish(current, { phase: 'failed', ...failure }, undefined, outcome)
    }
  } catch (error) {
    const reason = reasons.signInReason(error)
    if (reason !== 'unknown') {
      current.reason = reason
    }
    if (!current.ended.signal.aborted) {
      const message =
        (!host.profile && error instanceof Error && error.message) || signInFailure.SIGN_IN_FAILED
      console.warn('[antigravity] agy sign-in failed:', message)
      const outcome = signInTelemetry.classifySignInError(error)
      if (outcome === 'refused' && current.reason === 'launch_failed') {
        current.reason = 'unknown'
      }
      publish(current, { phase: 'failed', error: message }, undefined, outcome)
    }
  } finally {
    unsubShutdown()
    clearTimeout(deadline)
    current.attempt.finish(
      'error',
      current.reason ?? (signedIn ? 'save_failed' : 'unknown'),
      current.plan === 'single'
    )
    current.ended.abort()
    if (!host.profile && !signedIn && current.agy) {
      await host.afterFailedSignIn?.()
    }
    if (active === current) {
      active = null
    }
  }
}

/** Runs agy's login to its end: null when it signed in, else what to tell the person. An older agy
 *  has no `agy login`, so only its refusal of that syntax falls back to `agy acp --login`. */
async function logIn(
  current: Flow,
  host: AntigravityChatSignInHost
): Promise<signInFailure.AgyLoginFailureInfo | null> {
  const { signal } = current.ended
  current.reason = 'launch_failed'
  const launch = await host.agy(signal)
  current.reason = undefined
  const { prefixArgs = [], proxyFallbackReason } = launch
  if (host.profile) {
    const { runProfileLogin } = await import('../profiles/antigravity-profile-login')
    return runProfileLogin(host.profile, launch, signal, login, () => {
      signal.throwIfAborted()
      current.committing = true
    })
  }
  return login(launch.command, launch.env)
  async function login(command: string, env: Record<string, string>, dir?: string) {
    current.invocation = { command, prefixArgs }
    signal.throwIfAborted()
    const primary = dir ? ['--gemini_dir', dir, '--app_data_dir', 'antigravity-cli'] : []
    const acp = dir ? ['--gemini-dir', dir, '--app-data-dir', 'antigravity-cli'] : []
    const run = (args: string[]) => runAgyLogin(current, command, prefixArgs, env, args)
    const login = await run([...primary, 'login', '--no-browser'])
    const fallback =
      login?.exited &&
      !current.link &&
      !signal.aborted &&
      signInFailure.isUnsupportedAgyLoginCommand(login.tail)
    const exit = fallback ? await run(['acp', ...acp, '--login']) : login
    const failure = signInFailure.agyLoginExitFailureInfo(exit, proxyFallbackReason, current.plan)
    current.refused = failure?.refused
    current.reason =
      exit && failure?.reason === 'unknown' && !failure.refused
        ? reasons.loginFailureReason(exit.tail)
        : failure?.reason
    return failure?.info ?? null
  }
}

async function runAgyLogin(
  current: Flow,
  command: string,
  prefixArgs: readonly string[],
  env: Record<string, string>,
  args: string[]
): Promise<signInFailure.AgyLoginExit> {
  const { signal } = current.ended
  // `--no-browser` keeps agy from opening a browser on this host; `acp --login` may open one.
  current.hostOpenedBrowser = args[0] === 'acp' && agyOpensHostBrowser(env)
  current.attempt.setWay(current.hostOpenedBrowser ? 'browser' : 'pasted_code')
  current.reason = 'launch_failed'
  const agy = spawnProcess({ program: command, args: [...prefixArgs, ...args], env, stdio: 'pipe' })
  current.agy = agy
  let tail = ''
  let tailTruncated = false
  let planOutput = ''
  const readPlan = (text: string) => {
    if (!current.answered || agy.stdin.writableEnded || signal.aborted) {
      return
    }
    planOutput = (planOutput + text).slice(-OUTPUT_TAIL_CHARS)
    const choices = agyPlanPrompt(planOutput)
    if (!choices) {
      return
    }
    // Keep menu labels out of subsequent error classification and logs.
    tail = ''
    if (choices.length === 1) {
      current.plan = 'single'
      agy.stdin.end('1\n')
    } else {
      current.plan = choices.length ? 'plan_multiple' : 'plan_unrecognized'
      agy.stdin.end()
    }
  }
  let pending = ''
  const read = (chunk: Buffer | string): void => {
    const text = chunk.toString()
    if (tail.length + text.length > OUTPUT_TAIL_CHARS) {
      tailTruncated = true
    }
    tail = (tail + text).slice(-OUTPUT_TAIL_CHARS)
    pending += text
    const lines = pending.split(/\r?\n/)
    pending = lines.pop() ?? ''
    for (const line of lines) {
      receiveLine(current, line)
    }
  }
  agy.stdout.setEncoding('utf8')
  agy.stderr.setEncoding('utf8')
  agy.stdout.on('data', read)
  agy.stdout.on('data', readPlan)
  agy.stderr.on('data', read)
  agy.stdin.on('error', () => {})
  agy.once('spawn', () => {
    current.reason = undefined
  })
  const exit = await waitForAgyLoginExit(agy, signal)
  current.reason = undefined
  if (exit.code === 0 && !signal.aborted) {
    return null
  }
  const beforeLink = !current.link
  if (!signal.aborted) {
    const exitLabel =
      exit.code !== null ? `code ${exit.code}` : `signal ${exit.signal ?? 'unknown'}`
    const summary = current.plan
      ? ''
      : signInFailure.agyLoginLogSummary(tail, { truncated: tailTruncated })
    console.warn(
      `[antigravity] agy ${args.join(' ')} exited ${beforeLink ? 'before' : 'after'} sign-in link (${exitLabel})${summary ? `: ${summary}` : ''}`
    )
  }
  return { tail, truncated: tailTruncated, beforeLink, exited: exit.code !== null }
}

function receiveLine(current: Flow, line: string): void {
  const link = agyLoginLink(line)
  if (!link || current.ended.signal.aborted) {
    return
  }
  if (current.link) {
    if (link !== current.link) {
      publish(current, {
        phase: 'failed',
        error: HOST_COPY.antigravityMultipleSignInRequests,
        errorCode: 'antigravityMultipleSignInRequests'
      })
    }
    return
  }
  current.link = link
  publish(current, {
    phase: 'waiting',
    url: link,
    ...(current.hostOpenedBrowser ? { hostOpenedBrowser: true } : {})
  })
}

function ownFlow(owner: string, flowId: string): Flow {
  const current = active
  if (!running(current) || current.id !== flowId || current.owner !== owner) {
    throw new Error(NOT_ACTIVE)
  }
  return current
}

/** Stops agy and waits for it to exit. */
export async function cancelAntigravityChatSignIn(
  owner: string,
  flowId: string
): Promise<accountTypes.AntigravityChatSignInState | null> {
  const current = ownFlow(owner, flowId)
  publish(current, { phase: 'cancelled' }, undefined, 'cancelled')
  await current.done
  return readAntigravityChatSignInStatus(owner).flow
}

/** Hands agy the code, or the address of the page Google landed on, once per flow. */
export async function completeAntigravityChatSignIn(
  owner: string,
  flowId: string,
  pasted: string
): Promise<accountTypes.AntigravityChatSignInState | null> {
  const current = ownFlow(owner, flowId)
  if (current.answered) {
    throw new Error('That code was already sent. Wait for Antigravity to finish signing in.')
  }
  if (antigravityChatSignIn.get().value.flow?.phase !== 'waiting' || !current.agy) {
    throw new Error('Wait for the Google sign-in link before you paste a code.')
  }
  const answer = agyLoginAnswer(pasted)
  if (!answer) {
    throw new Error(
      'Paste the code Google shows after you sign in, or the address of that page, then try again.'
    )
  }
  current.answered = true
  const { stdin } = current.agy
  stdin.write(`${answer}\n`)
  // EOF releases an unfamiliar prompt without cutting short a slow code exchange.
  const inputDeadline = setTimeout(() => {
    if (!stdin.writableEnded) {
      stdin.end()
    }
  }, PLAN_INPUT_MS)
  current.agy.once('close', () => clearTimeout(inputDeadline))
  publish(current, { phase: 'verifying' })
  return readAntigravityChatSignInStatus(owner).flow
}
