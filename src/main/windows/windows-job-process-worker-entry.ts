import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { parentPort, workerData } from 'node:worker_threads'
import { createOutputSink } from '@orca/process-host/bounded-output-sink'
import { DEFAULT_MAX_OUTPUT_BYTES } from '@orca/process-host/process-spec'
import { installWorkerSendLedger } from '../worker-threads/worker-send-ledger'
import { resolveWindowsJobCommand } from './windows-job-command'
import { loadWindowsPipedJob } from './windows-piped-job-addon'
import type {
  WindowsJobMessage,
  WindowsJobProcessResult,
  WindowsJobRequest,
  WindowsJobStop
} from './windows-job-process'

const DRAIN_GRACE_MS = 2_000
const STOP_GRACE_MS = 8_000
const LIBUV_REQUIRED_ENV = [
  'HOMEDRIVE',
  'HOMEPATH',
  'LOGONSERVER',
  'PATH',
  'SYSTEMDRIVE',
  'SYSTEMROOT',
  'TEMP',
  'USERDOMAIN',
  'USERNAME',
  'USERPROFILE',
  'WINDIR'
]

function windowsEnvironment(env: NodeJS.ProcessEnv): Map<string, [string, string]> {
  const vars = new Map<string, [string, string]>()
  const keys: string[] = []
  for (const key in env) {
    keys.push(key)
  }
  const seen = new Set<string>()
  for (const key of keys.sort()) {
    const folded = key.toUpperCase()
    if (seen.has(folded)) {
      continue
    }
    seen.add(folded)
    const value = env[key]
    if (value === undefined) {
      continue
    }
    if (!key || key.includes('\0') || value.includes('\0')) {
      throw new Error('Invalid Windows environment entry')
    }
    vars.set(folded, [key, value])
  }
  return vars
}

async function execute(
  request: WindowsJobRequest,
  observeStderr: (bytes: Buffer) => Promise<void>,
  finishing: () => void
): Promise<WindowsJobProcessResult> {
  const { spec } = request
  const requestedStop = (): WindowsJobStop | null => {
    if (Atomics.load(request.cancel, 0) !== 0) {
      return 'cancel'
    }
    return request.deadline !== null && performance.now() >= request.deadline ? 'timeout' : null
  }
  const earlyStop = requestedStop()
  if (earlyStop) {
    return { kind: 'not_started', reason: earlyStop }
  }
  const open = loadWindowsPipedJob()
  if (!open) {
    return { kind: 'not_started', reason: 'windows-job-addon-unavailable-or-stale' }
  }

  let prepared
  try {
    const command = resolveWindowsJobCommand(spec, request.interpreters)
    if (!command) {
      return { kind: 'not_started', reason: 'batch-interpreter-unavailable' }
    }
    const { file, line, env: rawEnv, exactApplication } = command
    const env = windowsEnvironment(rawEnv)
    const parent = windowsEnvironment(process.env)
    const coverage = parent.get('NODE_V8_COVERAGE')
    if (coverage?.[1] && !Object.hasOwn(rawEnv, 'NODE_V8_COVERAGE')) {
      env.set('NODE_V8_COVERAGE', coverage)
    }
    for (const key of LIBUV_REQUIRED_ENV) {
      const entry = parent.get(key)
      if (!env.has(key) && entry) {
        env.set(key, entry)
      }
    }
    prepared = {
      file,
      line,
      cwd: spec.cwd || process.cwd(),
      environment: [...env.values()].map(([key, value]) => `${key}=${value}`),
      path: env.get('PATH')?.[1] ?? '',
      exactApplication
    }
  } catch {
    return { kind: 'not_started', reason: 'prepare-process' }
  }
  const afterPreparation = requestedStop()
  if (afterPreparation) {
    return { kind: 'not_started', reason: afterPreparation }
  }
  const job = open(
    prepared.file,
    prepared.line,
    prepared.cwd,
    prepared.environment,
    prepared.path,
    prepared.exactApplication
  )
  if (job.kind !== 'opened') {
    return job
  }
  try {
    const preResumeStop = requestedStop()
    if (!preResumeStop) {
      const resumeError = job.resume()
      if (resumeError) {
        return resumeError
      }
    }

    const limit = spec.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES
    const stdout = createOutputSink(limit, request.outputCapture)
    const stderr = createOutputSink(limit, request.outputCapture)
    let remaining =
      typeof spec.input === 'string' ? Buffer.from(spec.input) : Buffer.from(spec.input ?? [])
    let stop: WindowsJobStop | null = null
    let stopDeadline: number | undefined
    let drainDeadline: number | undefined
    let outputTruncated = false

    for (;;) {
      const state = job.poll(
        stop || preResumeStop || remaining.length === 0 ? undefined : remaining
      )
      if (state.kind !== 'state') {
        return state
      }
      remaining = remaining.subarray(state.inputClosed ? remaining.length : state.written)
      if (state.stdout?.length) {
        stdout.write(state.stdout)
      }
      if (state.stderr?.length) {
        stderr.write(state.stderr)
      }
      outputTruncated = stdout.truncated() || stderr.truncated()
      const nextStop =
        preResumeStop ??
        requestedStop() ??
        (spec.killOnOutputLimit && outputTruncated ? 'output_limit' : null)
      if (nextStop && !stop) {
        stop = nextStop
        stopDeadline = performance.now() + STOP_GRACE_MS
        finishing()
        if (!state.empty) {
          const stopError = job.stop()
          if (stopError) {
            return stopError
          }
        }
      }
      if (state.stderr?.length && request.observeStderr) {
        await observeStderr(state.stderr)
      }

      if (state.empty) {
        if (drainDeadline === undefined) {
          drainDeadline = performance.now() + DRAIN_GRACE_MS
          finishing()
        }
        if (state.drained && state.code !== undefined) {
          if (preResumeStop) {
            return { kind: 'not_started', reason: preResumeStop }
          }
          return {
            kind: 'quiescent',
            proof: 'windows_job_empty',
            stop,
            result: {
              code: state.code,
              signal: null,
              stdout: spec.captureStdoutAsBytes ? '' : stdout.text(),
              ...(spec.captureStdoutAsBytes ? { stdoutBytes: stdout.buffer() } : {}),
              stderr: spec.captureStderrAsBytes ? '' : stderr.text(),
              ...(spec.captureStderrAsBytes ? { stderrBytes: stderr.buffer() } : {}),
              timedOut: stop === 'timeout',
              outputTruncated
            }
          }
        }
      }
      const now = performance.now()
      if (drainDeadline !== undefined && now >= drainDeadline) {
        return { kind: 'unknown', reason: 'job-result-drain-incomplete' }
      }
      if (stopDeadline !== undefined && now >= stopDeadline) {
        return { kind: 'unknown', reason: 'job-stop-unverified' }
      }
      await delay(state.stdout?.length || state.stderr?.length || state.written ? 0 : 10)
    }
  } finally {
    job.close()
  }
}

installWorkerSendLedger('orca-windows-job-process')
const port = parentPort
if (port) {
  const send = (message: WindowsJobMessage, transfer?: ArrayBuffer[]): void =>
    port.postMessage(message, transfer)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runWindowsJobProcess constructs this worker with a WindowsJobRequest.
  const request = workerData as WindowsJobRequest
  void execute(
    request,
    async (bytes) => {
      const consumed = once(port, 'message')
      const owned = new Uint8Array(bytes)
      send({ type: 'stderr', bytes: owned }, [owned.buffer])
      await consumed
    },
    () => send({ type: 'finishing' })
  ).then(
    (outcome) => send({ type: 'done', outcome }),
    () => send({ type: 'done', outcome: { kind: 'unknown', reason: 'process-worker-exception' } })
  )
}
