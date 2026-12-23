// Signs agy itself in from Orca: `agy login --no-browser` (`agy acp --login` on an agy without it)
// on this host prints Google's link, which only the starting client sees, and reads back the code
// that client pastes; both speak that one-line protocol. One flow per host. Its login is agy's own
// Google login, the one terminal agy and Antigravity chats on agy's login use.

import { waitForAgyLoginExit } from './agy-login-exit'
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
import type * as accountTypes from '../../shared/agent-accounts/antigravity/antigravity-account-types'
import * as signInFailure from './antigravity-sign-in-failure'
import { agyLoginAnswer, agyLoginLink } from './antigravity-sign-in-url'
import { HOST_COPY } from '../../shared/host-copy/host-copy'

// Google's sign-in page stays usable about this long.
const FLOW_DEADLINE_MS = 300_000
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
  expiresAt: number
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

export const settled = (phase: Phase): boolean =>
  phase !== 'starting' && phase !== 'waiting' && phase !== 'verifying'
const running = (current: Flow | null): current is Flow => {
  const shown = antigravityChatSignIn.get().value.flow
  return current !== null && shown?.flowId === current.id && !settled(shown.phase)
}

function publish(
  current: Flow,
  next: Omit<accountTypes.AntigravityChatSignInState, 'flowId'>,
  auth?: accountTypes.AntigravityChatAuth
): void {
  const { value } = antigravityChatSignIn.get()
  if (current.committing && (next.phase === 'expired' || next.phase === 'cancelled')) {
    return
  }
  const shown = value.flow
  if (shown?.flowId !== current.id || settled(shown.phase)) {
    // A flow nothing shows any more can't be waited on: a settling one still stops agy.
    if (settled(next.phase)) {
      current.ended.abort()
    }
    return
  }
  const { id: flowId, owner, intent, expiresAt } = current
  const flow = { ...next, flowId, owner, intent, expiresAt }
  antigravityChatSignIn.set({ ...value, auth: auth ?? value.auth, flow })
  if (settled(next.phase)) {
    current.ended.abort()
  }
}

export function startAntigravityChatSignIn(
  host: AntigravityChatSignInHost,
  owner: string,
  intent: accountTypes.AntigravityChatSignInIntent = 'signIn'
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
  const current: Flow = {
    id: randomUUID(),
    target,
    owner,
    intent,
    ended: new AbortController(),
    done: Promise.resolve(),
    expiresAt: Date.now() + FLOW_DEADLINE_MS
  }
  active = current
  const { value } = antigravityChatSignIn.get()
  antigravityChatSignIn.set({
    ...value,
    flow: { flowId: current.id, owner, intent, phase: 'starting', expiresAt: current.expiresAt }
  })
  current.done = runFlow(current, host)
  return { flowId: current.id, status: readAntigravityChatSignInStatus(owner) }
}

async function runFlow(current: Flow, host: AntigravityChatSignInHost): Promise<void> {
  const deadline = setTimeout(() => publish(current, { phase: 'expired' }), FLOW_DEADLINE_MS)
  let signedIn = false
  try {
    const failure = await logIn(current, host)
    if (failure === null) {
      if (!host.profile && host.beforeSignedIn?.(current.invocation) === false) {
        publish(current, { phase: 'cancelled' })
      } else {
        signedIn = true
        publish(current, { phase: 'signedIn' }, host.profile ? undefined : 'signedIn')
        await host.signedIn(current.intent)
      }
    } else if (!current.ended.signal.aborted) {
      publish(current, { phase: 'failed', ...failure })
    }
  } catch (error) {
    const { value } = antigravityChatSignIn.get()
    if (signedIn && value.flow?.flowId === current.id) {
      // The account agy signed in to wasn't saved, so the flow ends failed rather than signedIn.
      const reason = error instanceof Error ? error.message : String(error)
      console.warn('[antigravity] agy signed in, but the account was not saved:', reason)
      const failed = `Antigravity signed in, but Orca couldn't save the account: ${reason}`
      antigravityChatSignIn.set({
        ...value,
        flow: { ...value.flow, phase: 'failed', error: failed }
      })
    } else if (!current.ended.signal.aborted) {
      const message =
        (!host.profile && error instanceof Error && error.message) || signInFailure.SIGN_IN_FAILED
      console.warn('[antigravity] agy sign-in failed:', message)
      publish(current, { phase: 'failed', error: message })
    }
  } finally {
    clearTimeout(deadline)
    current.ended.abort()
    if (!host.profile && !signedIn && current.agy) {
      await host.afterFailedSignIn?.()
    }
    active = null
    // Waits read an ended flow as verifying until its run lets go, so letting go is a change too.
    antigravityChatSignIn.set(antigravityChatSignIn.get().value)
  }
}

/** Runs agy's login to its end: null when it signed in, else what to tell the person. An older agy
 *  has no `agy login`, so only its refusal of that syntax falls back to `agy acp --login`. */
async function logIn(
  current: Flow,
  host: AntigravityChatSignInHost
): Promise<signInFailure.AgyLoginFailureInfo | null> {
  const { signal } = current.ended
  const launch = await host.agy(signal)
  const { prefixArgs = [], proxyFallbackReason } = launch
  if (host.profile) {
    const { runProfileLogin } = await import('./profiles/antigravity-profile-login')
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
    return signInFailure.agyLoginExitFailureInfo(exit, proxyFallbackReason)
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
  const agy = spawnProcess({ program: command, args: [...prefixArgs, ...args], env, stdio: 'pipe' })
  current.agy = agy
  let tail = ''
  let tailTruncated = false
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
  agy.stderr.on('data', read)
  agy.stdin.on('error', () => {})
  const exit = await waitForAgyLoginExit(agy, signal)
  if (exit.code === 0 && !signal.aborted) {
    return null
  }
  const beforeLink = !current.link
  if (!signal.aborted) {
    const exitLabel =
      exit.code !== null ? `code ${exit.code}` : `signal ${exit.signal ?? 'unknown'}`
    const summary = signInFailure.agyLoginLogSummary(tail, { truncated: tailTruncated })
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
  publish(current, { phase: 'cancelled' })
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
  current.agy.stdin.end(`${answer}\n`)
  publish(current, { phase: 'verifying' })
  return readAntigravityChatSignInStatus(owner).flow
}
