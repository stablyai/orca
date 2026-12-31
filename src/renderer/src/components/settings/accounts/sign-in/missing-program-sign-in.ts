import { createListenerSet } from '#shared/collections/listener-set'
import type { ManagedRuntimeInstallFailure } from '#shared/agent-launch/installation/managed-runtime-install'
import type { HostAccountSignInProvider } from '#shared/agent-accounts/host-account-sign-in-types'
import {
  cancelManagedRuntimeInstall,
  installManagedRuntime,
  observeManagedRuntimeInstall,
  readManagedRuntimeInstall,
  subscribeManagedRuntimeInstalls,
  type ManagedRuntimeInstallSubject
} from '@/runtime/hosts/installation/managed-runtime-install-status'

/** What Add does about a program this computer lacks. `download`: Orca's own copy, for an agent
 *  opened as a chat. `install`: the maker's installer, for one opened in a terminal. */
export type MissingProgramStep =
  | { kind: 'download'; failure?: { message: string; cause?: ManagedRuntimeInstallFailure } }
  /** `attempt` tells one run of the installer from the next. */
  | { kind: 'install'; phase: 'offered' | 'running' | 'failed'; attempt: number }

export type MissingProgramRun = {
  step: MissingProgramStep | null
  /** Install, or Try again. */
  proceed: () => void
  /** The installer's command ended; the next sign-in finds out whether it worked. */
  installerEnded: () => void
}

// A sign-in without a link (Windows) never says it found the program; a miss says so well within this.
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
  isMissing: (error: unknown) => boolean
  signIn: () => Promise<T>
  show: (run: MissingProgramRun) => void
  signal: AbortSignal
}): Promise<T> {
  const { agent, signal, show } = input
  const presses = createListenerSet()
  const ends = createListenerSet()
  const next = (listeners: typeof presses) =>
    untilAborted<void>(signal, (done) => listeners.subscribe(() => done()))
  const present = (step: MissingProgramStep | null) =>
    show({ step, proceed: presses.notify, installerEnded: ends.notify })
  let tried = 0
  for (;;) {
    const found = tried > 0 ? setTimeout(() => present(null), FOUND_AFTER_MS) : undefined
    try {
      return await input.signIn()
    } catch (error) {
      if (signal.aborted || !input.isMissing(error)) {
        throw error
      }
      if (input.opensAsChat && tried) {
        // Orca's copy is there and still not found, so another download would not help.
        throw error
      }
    } finally {
      clearTimeout(found)
    }
    if (input.opensAsChat) {
      for (;;) {
        present({ kind: 'download' })
        const failure = await downloadProgram(agent, signal)
        if (!failure) {
          break
        }
        const pressed = next(presses)
        present({ kind: 'download', failure })
        await pressed
      }
    } else {
      const pressed = next(presses)
      present({ kind: 'install', phase: tried ? 'failed' : 'offered', attempt: tried })
      await pressed
      const ended = next(ends)
      present({ kind: 'install', phase: 'running', attempt: tried + 1 })
      await ended
    }
    tried += 1
    signal.throwIfAborted()
  }
}

/** Null once Orca's copy is ready, else why it isn't. */
async function downloadProgram(
  agent: HostAccountSignInProvider,
  signal: AbortSignal
): Promise<{ message: string; cause?: ManagedRuntimeInstallFailure } | null> {
  const subject = programSubject(agent)
  const read = () => {
    const snapshot = readManagedRuntimeInstall(subject)
    return snapshot.kind === 'known' ? snapshot.state.operation : null
  }
  const release = observeManagedRuntimeInstall(subject)
  try {
    const before = read()
    const running = before && !SETTLED.has(before.phase) ? before.id : null
    let id: string | null
    try {
      id = await installManagedRuntime(subject)
    } catch (error) {
      signal.throwIfAborted()
      return { message: error instanceof Error ? error.message : String(error) }
    }
    // Someone else's download, joined from Settings or a chat, is theirs to cancel.
    const cancel = () => {
      if (id && id !== running) {
        void cancelManagedRuntimeInstall(subject, id).catch(() => {})
      }
    }
    if (signal.aborted) {
      cancel()
      signal.throwIfAborted()
    }
    signal.addEventListener('abort', cancel, { once: true })
    try {
      const ended = await untilAborted<ReturnType<typeof read>>(signal, (done) => {
        const check = () => {
          const operation = read()
          if (operation && (operation.id !== id || SETTLED.has(operation.phase))) {
            done(operation)
          }
        }
        const stop = subscribeManagedRuntimeInstalls(check)
        check()
        return stop
      })
      return ended?.phase === 'succeeded'
        ? null
        : { message: ended?.error ?? '', ...(ended?.failure && { cause: ended.failure }) }
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  } finally {
    release()
  }
}

function untilAborted<T>(
  signal: AbortSignal,
  wait: (done: (value: T) => void) => () => void
): Promise<T> {
  signal.throwIfAborted()
  const { promise, resolve, reject } = Promise.withResolvers<T>()
  const abort = () => reject(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  const stop = wait(resolve)
  return promise.finally(() => {
    signal.removeEventListener('abort', abort)
    stop()
  })
}
