import { createListenerSet } from '#shared/collections/listener-set'
import { errorMessage } from '#shared/errors/error-message'
import type { ManagedRuntimeInstallFailure } from '#shared/agent-launch/installation/managed-runtime-install'
import type { HostAccountSignInProvider } from '#shared/agent-accounts/host-account-sign-in-types'
import type { AccountSignInResultProps } from '#shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import { track } from '@/diagnostics/telemetry/telemetry'
import {
  cancelManagedRuntimeInstall,
  installManagedRuntime,
  observeManagedRuntimeInstall,
  readManagedRuntimeInstall,
  subscribeManagedRuntimeInstalls,
  type ManagedRuntimeInstallSubject
} from '@/runtime/hosts/installation/managed-runtime-install-status'
import { startInstaller, type InstallerRun } from './installer-run'

type DownloadFailure = { cause?: ManagedRuntimeInstallFailure }

/** What Add does about a program this computer lacks. `download`: Orca's own copy, for an agent
 *  opened as a chat. `install`: the maker's installer, for one opened in a terminal. */
type MissingProgramStep =
  | { kind: 'download'; failure?: DownloadFailure }
  | { kind: 'install'; phase: 'offered' | 'running' | 'failed'; installer: InstallerRun | null }

export type MissingProgramRun = {
  step: MissingProgramStep
  /** Install, or Try again. */
  proceed: () => void
}

// A sign-in without a link (Windows) never says it found the program; a miss says so within this.
const FOUND_AFTER_MS = 3_000

const SETTLED = new Set(['succeeded', 'failed', 'cancelled'])

export const programSubject = (agent: HostAccountSignInProvider): ManagedRuntimeInstallSubject => ({
  target: { kind: 'local' },
  runtimeId: null,
  agent
})

/** Signs in; when the program is missing, gets it the way the agent is opened and signs in again.
 *  Nothing outside Orca's data is installed before `proceed`. Aborting `signal` ends it with
 *  `signal.reason`, and no sign-in starts afterwards. */
export async function signInGettingProgram<T>(input: {
  agent: HostAccountSignInProvider
  opensAsChat: boolean
  way: AccountSignInResultProps['way']
  isMissing: (error: unknown) => boolean
  /** Calls `found` once the sign-in shows that it has its program. */
  signIn: (found: () => void) => Promise<T>
  show: (run: MissingProgramRun | null) => void
  signal: AbortSignal
}): Promise<T> {
  const { agent, signal, show } = input
  const presses = createListenerSet()
  const nextPress = () => untilAborted<void>(signal, (done) => presses.subscribe(() => done()))
  let installer: InstallerRun | null = null
  const closeInstaller = (): void => {
    installer?.close()
    installer = null
  }
  // The box then shows the sign-in itself, and never this program again.
  const found = (): void => {
    closeInstaller()
    show(null)
  }
  let working = true
  const present = (step: MissingProgramStep): void => {
    working = step.kind === 'download' ? !step.failure : step.phase === 'running'
    show({ step, proceed: presses.notify })
  }
  const download = async (missedAgain: boolean): Promise<void> => {
    // Orca's copy is there and still not found, which another look at the disk may repair.
    let failure: DownloadFailure | null = missedAgain ? {} : await downloadProgram(agent, signal)
    while (failure) {
      const pressed = nextPress()
      present({ kind: 'download', failure })
      await pressed
      present({ kind: 'download' })
      failure = await downloadProgram(agent, signal)
    }
    show(null)
  }
  const install = async (attempt: number): Promise<void> => {
    const pressed = nextPress()
    present({ kind: 'install', phase: attempt > 1 ? 'failed' : 'offered', installer })
    await pressed
    closeInstaller()
    const run = startInstaller(agent)
    installer = run
    present({ kind: 'install', phase: 'running', installer })
    await untilAborted<void>(signal, (done) => run.onEnded(done)).catch((reason: unknown) => {
      countProgram(agent, 'maker_installer', 'cancelled')
      throw reason
    })
  }
  // The installer's own exit code says nothing; the sign-in after it shows whether it worked.
  const countInstaller = (attempt: number, result: 'ok' | 'failed'): void => {
    if (attempt > 1 && !input.opensAsChat) {
      countProgram(agent, 'maker_installer', result)
    }
  }
  const attemptSignIn = async (attempt: number): Promise<{ signedIn: T } | null> => {
    const timer =
      attempt > 1 && !input.opensAsChat && input.way === 'browser'
        ? setTimeout(found, FOUND_AFTER_MS)
        : undefined
    try {
      const signedIn = await input.signIn(found)
      countInstaller(attempt, 'ok')
      return { signedIn }
    } catch (error) {
      if (!input.isMissing(error)) {
        countInstaller(attempt, 'ok')
        throw error
      }
      countInstaller(attempt, 'failed')
      return null
    } finally {
      clearTimeout(timer)
    }
  }
  const getProgram = async (attempt: number): Promise<void> => {
    try {
      signal.throwIfAborted()
      if (input.opensAsChat) {
        if (attempt === 1) {
          present({ kind: 'download' })
        }
        await download(attempt > 1)
      } else {
        await install(attempt)
      }
      signal.throwIfAborted()
    } catch (error) {
      // Main leaves a miss uncounted because this goes on; it ends here instead.
      track('account_sign_in_result', {
        provider: agent,
        kind: 'add',
        way: input.way,
        runtime: 'local',
        ...(working ? { result: 'cancelled' } : { result: 'error', reason: 'cli_missing' })
      })
      throw error
    }
  }
  try {
    for (let attempt = 1; ; attempt += 1) {
      const done = await attemptSignIn(attempt)
      if (done) {
        return done.signedIn
      }
      await getProgram(attempt)
    }
  } finally {
    closeInstaller()
  }
}

type ProgramResult = EventProps<'account_program_result'>

function countProgram(
  provider: HostAccountSignInProvider,
  program: ProgramResult['program'],
  result: ProgramResult['result'],
  cause?: ManagedRuntimeInstallFailure
): void {
  track('account_program_result', {
    provider,
    program,
    result,
    ...(result === 'failed' && { reason: cause?.code ?? 'other' })
  })
}

/** Null once Orca's copy is ready, else why it isn't. */
async function downloadProgram(
  agent: HostAccountSignInProvider,
  signal: AbortSignal
): Promise<DownloadFailure | null> {
  const subject = programSubject(agent)
  const read = () => {
    const snapshot = readManagedRuntimeInstall(subject)
    return snapshot.kind === 'known' ? snapshot.state.operation : null
  }
  const release = observeManagedRuntimeInstall(subject)
  const ended = (result: ProgramResult['result'], cause?: ManagedRuntimeInstallFailure): void =>
    countProgram(agent, 'orca_copy', result, cause)
  try {
    // Until the first answer, a download somebody else started can't be told from our own.
    await untilAborted<void>(signal, (done) => {
      const check = () => readManagedRuntimeInstall(subject).kind !== 'unknown' && done()
      const stop = subscribeManagedRuntimeInstalls(check)
      check()
      return stop
    })
    if (readManagedRuntimeInstall(subject).kind === 'readFailed') {
      ended('failed')
      return {}
    }
    const before = read()
    const running = before && !SETTLED.has(before.phase) ? before.id : null
    try {
      await installManagedRuntime(subject)
    } catch (error) {
      signal.throwIfAborted()
      console.warn(`[account-sign-in] ${agent} download refused:`, errorMessage(error))
      ended('failed')
      return {}
    }
    const id = read()?.id
    // Someone else's download, joined from Settings or a chat, is theirs to cancel.
    const cancel = () => {
      if (id && id !== running) {
        void cancelManagedRuntimeInstall(subject, id).catch(() => {})
      }
    }
    if (signal.aborted) {
      cancel()
    }
    signal.addEventListener('abort', cancel, { once: true })
    try {
      const last = await untilAborted<ReturnType<typeof read>>(signal, (done) => {
        const check = () => {
          const operation = read()
          if (!operation || operation.id !== id || SETTLED.has(operation.phase)) {
            done(operation)
          }
        }
        const stop = subscribeManagedRuntimeInstalls(check)
        check()
        return stop
      })
      if (last?.phase === 'succeeded') {
        ended('ok')
        return null
      }
      if (last?.phase === 'cancelled') {
        ended('cancelled')
        return {}
      }
      ended('failed', last?.failure)
      return last?.failure ? { cause: last.failure } : {}
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  } catch (error) {
    ended('cancelled')
    throw error
  } finally {
    release()
  }
}

function untilAborted<T>(
  signal: AbortSignal,
  wait: (done: (value: T) => void) => () => void
): Promise<T> {
  const { promise, resolve, reject } = Promise.withResolvers<T>()
  if (signal.aborted) {
    reject(signal.reason)
    return promise
  }
  const abort = () => reject(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  const stop = wait(resolve)
  return promise.finally(() => {
    signal.removeEventListener('abort', abort)
    stop()
  })
}
