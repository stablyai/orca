import { AGENT_LAUNCH_MEMORY_QUEUE_CAPABILITY } from '../../../shared/agent-launch/contracts/agent-launch-runtime-capability'
import { runProcess } from '@orca/process-host'
import { isAbsolute } from 'node:path'
import { OrchestrationError } from './orchestration-error'

export function localWorkerPolicyEnabled(): boolean {
  return process.platform === 'darwin' && process.env.ORCA_LOCAL_WORKER_POLICY !== undefined
}

export function localWorkerPolicyCapabilities(): string[] {
  return localWorkerPolicyEnabled()
    ? ['orchestration.local-worker-policy.v1', AGENT_LAUNCH_MEMORY_QUEUE_CAPABILITY]
    : []
}

async function runWorkerPolicy(
  args: string[],
  signal?: AbortSignal,
  timeout: number | null = null
) {
  const executable = process.env.ORCA_LOCAL_WORKER_POLICY
  if (!executable || !isAbsolute(executable)) {
    throw new Error('ORCA_LOCAL_WORKER_POLICY must name the absolute path to orca-slot-cli.')
  }
  signal?.throwIfAborted()
  const result = await runProcess({
    program: executable,
    args: ['runtime-policy', ...args],
    signal,
    ...(args[0] === 'admit' && {
      env: { ...process.env, ORCA_SLOT_POLICY_PARENT_PID: String(process.pid) },
      // Direct parenting lets the helper cancel an orphaned wait after a host crash.
      launch: () => null
    }),
    timeoutMs: timeout,
    maxOutputBytes: 16_384
  })
  if (result.code !== 0) {
    throw new Error(result.stderr.trim() || 'Local worker policy did not admit the operation.')
  }
  signal?.throwIfAborted()
}

export async function admitLocalWorkerStart(
  params: { on?: string; worktree?: string; setup?: string },
  signal?: AbortSignal
): Promise<void> {
  if (params.on) {
    return
  }
  const creates = params.worktree === 'new-child' || params.worktree === 'new-top-level'
  await admitLocalWorker(creates && params.setup !== 'skip', signal)
}

export async function admitLocalWorker(
  setup: boolean,
  signal?: AbortSignal,
  assertWanted?: () => void | Promise<void>
): Promise<void> {
  if (!localWorkerPolicyEnabled()) {
    return
  }
  const cancel = new AbortController()
  const signals = [signal, ...(assertWanted ? [cancel.signal] : [])].filter(
    (value): value is AbortSignal => value !== undefined
  )
  const waiting = signals.length > 0 ? AbortSignal.any(signals) : undefined
  const check = () => Promise.resolve().then(() => assertWanted?.())
  await check()
  let timer: ReturnType<typeof setTimeout> | undefined
  let finished = false
  const monitor = (delay: number): void => {
    timer = setTimeout(() => {
      void check().then(
        () => {
          if (!finished) {
            monitor(Math.min(delay * 2, 4000))
          }
        },
        (error: unknown) => cancel.abort(error)
      )
    }, delay).unref()
  }
  if (assertWanted) {
    monitor(250)
  }
  try {
    await runWorkerPolicy(
      ['admit', setup ? 'agent-with-setup' : 'agent', ...(waiting ? ['--queue'] : [])],
      waiting
    )
  } catch (error) {
    cancel.signal.throwIfAborted()
    throw new OrchestrationError(
      'memory_admission_refused',
      error instanceof Error && error.message
        ? error.message
        : 'Local worker admission failed or was canceled.',
      { effectsApplied: false }
    )
  } finally {
    finished = true
    clearTimeout(timer)
  }
  await check()
  waiting?.throwIfAborted()
}

export async function verifyLocalWorkerRelease(
  path: string,
  branch: string,
  target?: { remoteName: string; branchName: string }
): Promise<boolean> {
  try {
    await runWorkerPolicy(
      ['verify-release', path, branch, ...(target ? [target.remoteName, target.branchName] : [])],
      undefined,
      20_000
    )
    return true
  } catch {
    return false
  }
}
