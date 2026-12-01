import { spawnWorkerThread } from '../../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../worker-threads/worker-thread-entry-path'

export type CodexHomeOwnershipQuery = {
  candidatePath: string
  managedAccountsRoot: string
  systemCodexHomePath: string
  expectedAccountId?: string
}

export type CodexHomeReadJob = {
  launchEnv: Record<string, string>
  ownership: CodexHomeOwnershipQuery | null
}

/** What the host's read of the Codex launch home learns from disk. */
export type CodexHomeReadFacts = {
  customOverride: boolean
  verdict:
    | { kind: 'owned'; homePath: string }
    | { kind: 'untrusted'; reason: string }
    | { kind: 'indeterminate'; error: string }
    | null
}

export type CodexHomeReadWorkerOptions = {
  workerPath?: string
  signal?: AbortSignal
  timeoutMs?: number
}

const WORKER_FILENAME = 'codex-home-read-worker-entry.js'
const DEFAULT_READ_TIMEOUT_MS = 10_000

function isStringRecord(value: unknown): value is Record<string, string> {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.values(value).every((entry) => typeof entry === 'string')
  )
}

export function parseCodexHomeReadJob(value: unknown): CodexHomeReadJob | null {
  if (typeof value !== 'object' || value === null || !('launchEnv' in value)) {
    return null
  }
  const { launchEnv } = value
  const ownership = 'ownership' in value ? value.ownership : null
  if (!isStringRecord(launchEnv)) {
    return null
  }
  if (ownership === null) {
    return { launchEnv, ownership: null }
  }
  if (
    typeof ownership !== 'object' ||
    !('candidatePath' in ownership) ||
    typeof ownership.candidatePath !== 'string' ||
    !('managedAccountsRoot' in ownership) ||
    typeof ownership.managedAccountsRoot !== 'string' ||
    !('systemCodexHomePath' in ownership) ||
    typeof ownership.systemCodexHomePath !== 'string'
  ) {
    return null
  }
  const expectedAccountId =
    'expectedAccountId' in ownership && typeof ownership.expectedAccountId === 'string'
      ? ownership.expectedAccountId
      : undefined
  return {
    launchEnv,
    ownership: {
      candidatePath: ownership.candidatePath,
      managedAccountsRoot: ownership.managedAccountsRoot,
      systemCodexHomePath: ownership.systemCodexHomePath,
      ...(expectedAccountId !== undefined ? { expectedAccountId } : {})
    }
  }
}

function parseFacts(value: unknown): CodexHomeReadFacts | null {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('customOverride' in value) ||
    typeof value.customOverride !== 'boolean' ||
    !('verdict' in value)
  ) {
    return null
  }
  const { verdict } = value
  if (verdict === null) {
    return { customOverride: value.customOverride, verdict: null }
  }
  if (typeof verdict !== 'object' || !('kind' in verdict)) {
    return null
  }
  if (verdict.kind === 'owned' && 'homePath' in verdict && typeof verdict.homePath === 'string') {
    return {
      customOverride: value.customOverride,
      verdict: { kind: 'owned', homePath: verdict.homePath }
    }
  }
  if (verdict.kind === 'untrusted' && 'reason' in verdict && typeof verdict.reason === 'string') {
    return {
      customOverride: value.customOverride,
      verdict: { kind: 'untrusted', reason: verdict.reason }
    }
  }
  if (verdict.kind === 'indeterminate' && 'error' in verdict && typeof verdict.error === 'string') {
    return {
      customOverride: value.customOverride,
      verdict: { kind: 'indeterminate', error: verdict.error }
    }
  }
  return null
}

function defaultWorkerPath(): string {
  return resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), WORKER_FILENAME)
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('The Codex home read was aborted', 'AbortError')
}

/** Runs the host's synchronous Codex home checks on a worker, so a caller on main never blocks. */
export function readCodexHomeFactsInWorker(
  job: CodexHomeReadJob,
  options: CodexHomeReadWorkerOptions = {}
): Promise<CodexHomeReadFacts> {
  const { signal, timeoutMs = DEFAULT_READ_TIMEOUT_MS, workerPath = defaultWorkerPath() } = options
  if (signal?.aborted) {
    return Promise.reject(abortReason(signal))
  }
  return new Promise((resolve, reject) => {
    const worker = spawnWorkerThread(workerPath, {
      name: 'orca-codex-home-read',
      workerData: job
    })
    let exited = false
    let settled = false
    let stopReason: { error: unknown } | null = null
    let terminationFailed = false
    let result: CodexHomeReadFacts | null = null
    let failure = 'The Codex home read failed'

    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }

    const settleResolve = (facts: CodexHomeReadFacts) => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      resolve(facts)
    }

    const settleReject = (error: unknown) => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      reject(error)
    }

    const terminateWith = (error: unknown) => {
      if (stopReason !== null || settled) {
        return
      }
      stopReason = { error }
      cleanup()
      void worker.terminate().then(
        () => {
          settleReject(error)
        },
        () => {
          terminationFailed = true
          if (exited) {
            settleReject(error)
          }
        }
      )
    }

    const onAbort = () => {
      terminateWith(signal ? abortReason(signal) : new Error('The Codex home read was aborted'))
    }

    const timer = setTimeout(() => {
      terminateWith(new Error('The Codex home read timed out'))
    }, timeoutMs)

    signal?.addEventListener('abort', onAbort, { once: true })

    worker.once('message', (message: unknown) => {
      if (typeof message === 'object' && message !== null && 'ok' in message) {
        if (message.ok === true && 'facts' in message) {
          result = parseFacts(message.facts)
        } else if ('error' in message && typeof message.error === 'string') {
          failure = message.error
        }
      }
    })
    worker.once('error', (error) => {
      failure = error.message
    })
    worker.once('exit', () => {
      exited = true
      cleanup()
      if (stopReason !== null) {
        if (terminationFailed) {
          settleReject(stopReason.error)
        }
        return
      }
      if (result) {
        settleResolve(result)
      } else {
        settleReject(new Error(failure))
      }
    })
  })
}
