// Signs agy itself in from Orca: `agy login --no-browser` (`agy acp --login` on an agy without it)
// on this host prints Google's link, which only the starting client sees, and reads back the code
// that client pastes; both speak that one-line protocol. One flow per host. Its login is agy's own
// Google login, the one terminal agy and Antigravity chats on agy's login use.

import { randomUUID } from 'node:crypto'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { spawnProcess } from '@orca/process-host'
import type * as accountTypes from '../../shared/agent-accounts/antigravity/antigravity-account-types'
import { antigravityChatSignIn } from './antigravity-chat-account'
import { agyOpensHostBrowser } from './antigravity-chat-credential'
import * as signInFailure from './antigravity-sign-in-failure'
import { agyLoginAnswer, agyLoginLink } from './antigravity-sign-in-url'
import { HOST_COPY } from '../../shared/host-copy/host-copy'

// Google's sign-in page stays usable about this long.
const FLOW_DEADLINE_MS = 300_000
const OUTPUT_TAIL_CHARS = 4_000
const NOT_ACTIVE = 'This sign-in is no longer active in this client.'

type Phase = accountTypes.AntigravityChatSignInState['phase']
type AgyInvocation = { command: string; prefixArgs?: readonly string[] }
type AgySignInLaunch = AgyInvocation & { env: Record<string, string>; proxyFallbackReason?: string }
type Flow = {
  id: string
  owner: string
  intent: accountTypes.AntigravityChatSignInIntent
  ended: AbortController
  done: Promise<void>
  link?: string
  hostOpenedBrowser?: boolean
  agy?: ChildProcessWithoutNullStreams
  invocation?: AgyInvocation
  answered?: boolean
}

export type AntigravityChatSignInHost = {
  /** agy and the environment a chat on agy's own home runs it with. */
  agy(signal: AbortSignal): Promise<AgySignInLaunch>
  /** Runs synchronously before `signedIn` publishes so re-reads see invalidated caches. */
  beforeSignedIn?: (invocation?: AgyInvocation) => boolean | void
  /** agy's login changed: whatever vouched for or ran on the previous one reads it again, and an
   *  added account is saved before the flow ends. */
  signedIn(intent: accountTypes.AntigravityChatSignInIntent): Promise<void> | void
  /** Runs before the sign-in hold releases when `agy` was spawned and exited without completing. */
  afterFailedSignIn?: () => Promise<void> | void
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
  auth?: accountTypes.AntigravityChatAuth
): void {
  const { value } = antigravityChatSignIn.get()
  const shown = value.flow
  if (shown?.flowId !== current.id || settled(shown.phase)) {
    // A flow nothing shows any more can't be waited on: a settling one still stops agy.
    if (settled(next.phase)) {
      current.ended.abort()
    }
    return
  }
  const flow = { ...next, flowId: current.id, owner: current.owner, intent: current.intent }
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
  if (active) {
    if (active.owner !== owner) {
      throw new Error('Antigravity sign-in is already in progress in another client.')
    }
    if (!running(active)) {
      throw new Error('The last Antigravity sign-in is still stopping. Try again in a moment.')
    }
    return { flowId: active.id, status: readAntigravityChatSignInStatus(owner) }
  }
  const current: Flow = {
    id: randomUUID(),
    owner,
    intent,
    ended: new AbortController(),
    done: Promise.resolve()
  }
  active = current
  const { value } = antigravityChatSignIn.get()
  antigravityChatSignIn.set({
    ...value,
    flow: { flowId: current.id, owner, intent, phase: 'starting' }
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
      if (host.beforeSignedIn?.(current.invocation) === false) {
        publish(current, { phase: 'cancelled' })
      } else {
        signedIn = true
        publish(current, { phase: 'signedIn' }, 'signedIn')
        await host.signedIn(current.intent)
      }
    } else if (!current.ended.signal.aborted) {
      publish(current, { phase: 'failed', ...failure })
    }
  } catch (error) {
    if (!current.ended.signal.aborted) {
      console.warn('[antigravity] agy sign-in failed:', error)
      publish(current, {
        phase: 'failed',
        error:
          error instanceof Error && error.message
            ? error.message
            : signInFailure.agyLoginFailure('')
      })
    }
  } finally {
    clearTimeout(deadline)
    current.ended.abort()
    if (!signedIn && current.agy) {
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
  const { command, prefixArgs = [], env, proxyFallbackReason } = await host.agy(signal)
  current.invocation = { command, prefixArgs }
  signal.throwIfAborted()
  const login = await runAgyLogin(current, command, prefixArgs, env, ['login', '--no-browser'])
  const fallback =
    login?.exited &&
    !current.link &&
    !signal.aborted &&
    signInFailure.isUnsupportedAgyLoginCommand(login.tail)
  const exit = fallback
    ? await runAgyLogin(current, command, prefixArgs, env, ['acp', '--login'])
    : login
  return signInFailure.agyLoginExitFailureInfo(exit, proxyFallbackReason)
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
  const stop = (): void => {
    agy.kill()
  }
  signal.addEventListener('abort', stop, { once: true })
  try {
    const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
      (resolve, reject) => {
        agy.once('error', reject)
        agy.once('close', (code, exitSignal) => resolve({ code, signal: exitSignal }))
      }
    )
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
  } finally {
    signal.removeEventListener('abort', stop)
  }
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

export const subscribeAntigravityChatSignIn = (onChange: () => void): (() => void) =>
  antigravityChatSignIn.subscribe(onChange)

/** Hide the flow ID and sign-in link from other clients. */
export function readAntigravityChatSignInStatus(
  owner: string
): accountTypes.AntigravityChatSignInStatus {
  const { value, revision } = antigravityChatSignIn.get()
  const invalidation = value.invalidation ? { invalidation: value.invalidation } : {}
  if (!value.flow) {
    return { revision, auth: value.auth, flow: null, ...invalidation }
  }
  const { owner: starter, ...state } = value.flow
  const { phase, error, errorCode, verificationRequired } = state
  const flow =
    starter === owner ? state : { flowId: null, phase, error, errorCode, verificationRequired }
  return { revision, auth: value.auth, flow, ...invalidation }
}
