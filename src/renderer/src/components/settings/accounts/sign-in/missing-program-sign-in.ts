import { createListenerSet } from '#shared/collections/listener-set'
import { errorMessage } from '#shared/errors/error-message'
import type { ManagedRuntimeInstallFailure } from '#shared/agent-launch/installation/managed-runtime-install'
import type { HostAccountSignInProvider } from '#shared/agent-accounts/host-account-sign-in-types'
import type { AccountSignInResultProps } from '#shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import { track } from '@/diagnostics/telemetry/telemetry'
import {
  cancelManagedRuntimeInstall,
  installManagedRuntime,
  observeManagedRuntimeInstall,
  readManagedRuntimeInstall,
  subscribeManagedRuntimeInstalls,
  type ManagedRuntimeInstallSubject
} from '@/runtime/hosts/installation/managed-runtime-install-status'

type DownloadFailure = { cause?: ManagedRuntimeInstallFailure }

/** The download of the program an Add lacks; `failure` once it stopped without one. */
export type MissingProgramRun = {
  failure?: DownloadFailure
  /** Try again. */
  proceed: () => void
}

const SETTLED = new Set(['succeeded', 'failed', 'cancelled'])

export const programSubject = (agent: HostAccountSignInProvider): ManagedRuntimeInstallSubject => ({
  target: { kind: 'local' },
  runtimeId: null,
  agent
})

/** Signs in; when the program is missing, downloads Orca's own copy and signs in again. Aborting
 *  `signal` ends it with `signal.reason`, and no sign-in starts afterwards. */
export async function signInGettingProgram<T>(input: {
  agent: HostAccountSignInProvider
  way: AccountSignInResultProps['way']
  isMissing: (error: unknown) => boolean
  signIn: () => Promise<T>
  show: (run: MissingProgramRun | null) => void
  signal: AbortSignal
}): Promise<T> {
  const { agent, signal, show } = input
  const presses = createListenerSet()
  let working = true
  const present = (failure?: DownloadFailure): void => {
    working = !failure
    show({ failure, proceed: presses.notify })
  }
  const download = async (missedAgain: boolean): Promise<void> => {
    // Orca's copy is there and still not found, which another look at the disk may repair.
    let failure: DownloadFailure | null = missedAgain ? {} : await downloadProgram(agent, signal)
    while (failure) {
      const pressed = untilAborted<void>(signal, (done) => presses.subscribe(() => done()))
      present(failure)
      await pressed
      present()
      failure = await downloadProgram(agent, signal)
    }
    show(null)
  }
  for (let missedBefore = false; ; missedBefore = true) {
    try {
      return await input.signIn()
    } catch (error) {
      if (!input.isMissing(error)) {
        throw error
      }
    }
    try {
      signal.throwIfAborted()
      if (!missedBefore) {
        present()
      }
      await download(missedBefore)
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
  const ended = (
    result: 'ok' | 'failed' | 'cancelled',
    cause?: ManagedRuntimeInstallFailure
  ): void =>
    track('account_program_result', {
      provider: agent,
      program: 'orca_copy',
      result,
      ...(result === 'failed' && { reason: cause?.code ?? 'other' })
    })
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
