import { spawn, type ChildProcess } from 'node:child_process'
import {
  childProcessHasExited,
  signalProcessTree
} from '@orca/process-host/process-tree-termination'
import { createPosixGroupTermination } from '@orca/process-host/posix-group-termination'
import { createOutputSink } from '@orca/process-host/bounded-output-sink'
import type { ClientChannel } from 'ssh2'
import type { AutomationPrecheck } from '#shared/automations/automation-definition'
import type { AutomationPrecheckResult } from '#shared/automations/history/automation-run'
import { MAX_AUTOMATION_PRECHECK_OUTPUT_CHARS } from '#shared/automations/launch/automation-precheck'
import { getSshConnectionManager } from '../../ssh/targets/ssh-target-registry'
import { isHostShuttingDown, onHostShutdown } from '../../host/host-shutdown-state'
import { AutomationDispatchCancelledError } from './automation-dispatch-cancelled-error'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import { terminateWindowsProcessTree } from '../../pty/process-retirement/windows-process-tree-kill'
import { errorMessage } from '#shared/errors/error-message'
import { sliceTailAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { applyHostHookOrcaCliEnv } from '../../workspace-hooks/hook-orca-cli-env'
import { removeOrcaVirtualDisplayEnv } from '#shared/agent-launch/startup/parent-agent-session-env'
import { resolveHookCommand } from '../../workspace-hooks/windows-hook-command'
import {
  decodeShellOutputTail,
  decodeWindowsShellOutput
} from '../../windows/windows-shell-output-decoding'

type AutomationPrecheckExecutionTarget =
  | {
      type: 'local'
      cwd: string
    }
  | {
      type: 'ssh'
      cwd: string
      connectionId: string
    }

type TailBuffer = { content: string; truncated: boolean }

function appendTail(buffer: TailBuffer, chunk: string): TailBuffer {
  const content = `${buffer.content}${chunk}`
  if (content.length <= MAX_AUTOMATION_PRECHECK_OUTPUT_CHARS) {
    return { ...buffer, content }
  }
  return {
    content: sliceTailAtCodeUnitLimit(content, MAX_AUTOMATION_PRECHECK_OUTPUT_CHARS),
    truncated: true
  }
}

// Four bytes per character keeps enough raw output to fill the character cap after decoding.
const MAX_PRECHECK_OUTPUT_BYTES = MAX_AUTOMATION_PRECHECK_OUTPUT_CHARS * 4

// Decode once at the end so characters split across chunks survive and cmd.exe messages can use its code page.
function decodeByteTail(
  sink: ReturnType<typeof createOutputSink>,
  decode: (bytes: Buffer) => string
): TailBuffer {
  const truncated = sink.truncated()
  return appendTail(
    { content: '', truncated },
    decodeShellOutputTail(sink.buffer(), truncated, decode)
  )
}

function createPrecheckResult(args: {
  precheck: AutomationPrecheck
  startedAt: number
  stdout: TailBuffer
  stderr: TailBuffer
  exitCode: number | null
  timedOut: boolean
  error: string | null
}): AutomationPrecheckResult {
  const completedAt = Date.now()
  return {
    command: args.precheck.command,
    exitCode: args.exitCode,
    timedOut: args.timedOut,
    durationMs: Math.max(0, completedAt - args.startedAt),
    stdout: args.stdout.content,
    stderr: args.stderr.content,
    stdoutTruncated: args.stdout.truncated,
    stderrTruncated: args.stderr.truncated,
    error: args.error,
    startedAt: args.startedAt,
    completedAt
  }
}

/** Main-process precheck outcome; `refused` stays in memory (stripped on persistence) so policy refusals never run anyway. */
export type AutomationPrecheckRunResult = AutomationPrecheckResult & {
  refused?: true
}

export function failedPrecheckResult(
  precheck: AutomationPrecheck,
  startedAt: number,
  error: string,
  refused?: true
): AutomationPrecheckRunResult {
  const result = createPrecheckResult({
    precheck,
    startedAt,
    stdout: { content: '', truncated: false },
    stderr: { content: '', truncated: false },
    exitCode: null,
    timedOut: false,
    error
  })
  return refused ? { ...result, refused } : result
}

export function killWindowsPrecheckProcessTree(child: ChildProcess): void {
  // An exited root's pid may be reused before close; only the handle kill is safe then.
  if (!child.pid || childProcessHasExited(child)) {
    child.kill()
    return
  }
  // Shell prechecks can leave descendants running after the root exits.
  void terminateWindowsProcessTree(child.pid, {
    site: 'automation-precheck-timeout',
    timeoutMs: 30_000
  }).then((ended) => {
    if (!ended) {
      child.kill()
    }
  })
}

async function runLocalPrecheck(
  precheck: AutomationPrecheck,
  target: Extract<AutomationPrecheckExecutionTarget, { type: 'local' }>,
  env?: Readonly<Record<string, string>>,
  signal?: AbortSignal
): Promise<AutomationPrecheckResult> {
  const startedAt = Date.now()
  try {
    const runner = await resolveHookCommand(precheck.command, { failFast: false })
    try {
      if (signal?.aborted) {
        return failedPrecheckResult(precheck, startedAt, errorMessage(signal.reason))
      }
      return await spawnLocalPrecheck(precheck, target, runner.command, startedAt, env, signal)
    } finally {
      await runner.cleanup?.()
    }
  } catch (error) {
    return failedPrecheckResult(precheck, startedAt, errorMessage(error))
  }
}

function spawnLocalPrecheck(
  precheck: AutomationPrecheck,
  target: Extract<AutomationPrecheckExecutionTarget, { type: 'local' }>,
  command: string,
  startedAt: number,
  env?: Readonly<Record<string, string>>,
  signal?: AbortSignal
): Promise<AutomationPrecheckResult> {
  const shutdownError = 'Orca is shutting down.'
  if (process.platform !== 'win32' && isHostShuttingDown()) {
    return Promise.resolve(failedPrecheckResult(precheck, startedAt, shutdownError))
  }
  const timeoutMs = precheck.timeoutSeconds * 1000
  return new Promise((resolve) => {
    const stdout = createOutputSink(MAX_PRECHECK_OUTPUT_BYTES, 'tail')
    const stderr = createOutputSink(MAX_PRECHECK_OUTPUT_BYTES, 'tail')
    let timedOut = false
    let stopping = false
    let settled = false
    let timeout: ReturnType<typeof setTimeout> | null = null
    let unsubscribeShutdown: (() => void) | undefined

    const childEnv = { ...process.env, ...env }
    removeOrcaVirtualDisplayEnv(childEnv, env)
    applyHostHookOrcaCliEnv(childEnv)
    const child = spawn(command, {
      cwd: target.cwd,
      detached: process.platform !== 'win32',
      // Nothing writes precheck input; an open stdin pipe hangs commands that read to EOF.
      stdio: ['ignore', 'pipe', 'pipe'],
      env: childEnv,
      shell: true,
      windowsHide: true
    })

    const settle = (exitCode: number | null, error: string | null): void => {
      if (settled) {
        return
      }
      settled = true
      signal?.removeEventListener('abort', onAbort)
      unsubscribeShutdown?.()
      if (timeout) {
        clearTimeout(timeout)
        timeout = null
      }
      resolve(
        createPrecheckResult({
          precheck,
          startedAt,
          stdout: decodeByteTail(stdout, decodeWindowsShellOutput),
          stderr: decodeByteTail(stderr, decodeWindowsShellOutput),
          exitCode,
          timedOut,
          error
        })
      )
    }

    const posixGroup =
      process.platform === 'win32' ? null : createPosixGroupTermination(child, () => undefined)
    // Why: close can come before SIGKILL reaches a member that ignored SIGTERM, or never while a
    // descendant the kill cannot reach holds the pipes, so a stopped precheck settles on its kill.
    const settleStopped = (error: string): void => {
      child.stdout?.destroy()
      child.stderr?.destroy()
      settle(null, error)
    }
    const stopProcessTree = (error: string, onTimeout: boolean): void => {
      if (settled || stopping) {
        return
      }
      stopping = true
      timedOut = onTimeout
      if (posixGroup) {
        void posixGroup.stop().then(() => settleStopped(error))
        return
      }
      killWindowsPrecheckProcessTree(child)
      settleStopped(error)
    }

    const onAbort = (): void => stopProcessTree(errorMessage(signal?.reason), false)

    if (posixGroup) {
      unsubscribeShutdown = onHostShutdown(() => {
        // The host can exit before the timeout's SIGTERM grace period ends.
        void signalProcessTree(child, 'SIGKILL')
        if (!timedOut) {
          settle(null, shutdownError)
        }
      })
    }

    timeout = setTimeout(() => {
      stopProcessTree(`Precheck timed out after ${precheck.timeoutSeconds}s.`, true)
    }, timeoutMs)

    child.stdout?.on('data', stdout.write)
    child.stderr?.on('data', stderr.write)
    child.on('error', (error) => {
      settle(null, error.message)
    })
    child.on('close', (code) => {
      if (!stopping) {
        settle(typeof code === 'number' ? code : null, null)
      } else if (posixGroup) {
        posixGroup.close()
      }
    })
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

const decodeUtf8 = (bytes: Buffer): string => bytes.toString('utf8')

function runSshChannelPrecheck(args: {
  precheck: AutomationPrecheck
  channel: ClientChannel
  startedAt: number
  signal?: AbortSignal
}): Promise<AutomationPrecheckResult> {
  const { precheck, channel, startedAt, signal } = args
  const timeoutMs = precheck.timeoutSeconds * 1000
  return new Promise((resolve) => {
    const stdout = createOutputSink(MAX_PRECHECK_OUTPUT_BYTES, 'tail')
    const stderr = createOutputSink(MAX_PRECHECK_OUTPUT_BYTES, 'tail')
    let exitCode: number | null = null
    let settled = false

    const settle = (exitCode: number | null, error: string | null, timedOut = false): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timeout)
      signal?.removeEventListener('abort', onAbort)
      channel.off('data', stdout.write)
      channel.stderr.off('data', stderr.write)
      resolve(
        createPrecheckResult({
          precheck,
          startedAt,
          stdout: decodeByteTail(stdout, decodeUtf8),
          stderr: decodeByteTail(stderr, decodeUtf8),
          exitCode,
          timedOut,
          error
        })
      )
    }

    const onAbort = (): void => {
      settle(null, errorMessage(signal?.reason))
      channel.close()
    }
    const timeout = setTimeout(() => {
      // A stalled SSH peer may never acknowledge the close.
      settle(null, `Precheck timed out after ${precheck.timeoutSeconds}s.`, true)
      channel.close()
    }, timeoutMs)

    const fail = (error: Error): void => settle(null, error.message)
    channel.on('error', fail)
    channel.stderr.on('error', fail)
    channel.on('data', stdout.write)
    channel.stderr.on('data', stderr.write)
    channel.on('exit', (code: number | null) => {
      exitCode = typeof code === 'number' ? code : null
    })
    channel.on('close', (code?: number | null) => {
      if (typeof code === 'number') {
        exitCode = code
      }
      settle(exitCode, null)
    })
    if (signal?.aborted) {
      onAbort()
    } else {
      signal?.addEventListener('abort', onAbort, { once: true })
    }
  })
}

async function runSshPrecheck(
  precheck: AutomationPrecheck,
  target: Extract<AutomationPrecheckExecutionTarget, { type: 'ssh' }>,
  signal?: AbortSignal
): Promise<AutomationPrecheckResult> {
  const startedAt = Date.now()
  const manager = getSshConnectionManager()
  const connection = manager?.getConnection(target.connectionId)
  if (!connection || connection.getState().status !== 'connected') {
    return failedPrecheckResult(precheck, startedAt, 'SSH target is not connected.')
  }
  try {
    // Why: `cd && cmd` would still run `||`, `;` and later lines in $HOME when cd fails.
    // Why: a short ssh2 exec gets no EOF on stdin, so readers like `cat` would hang until the timeout.
    const remoteCommand = `cd ${quotePosixShell(target.cwd)} || exit\nexec </dev/null\n${precheck.command}`
    const channel = await connection.execWithClosedStdin(remoteCommand, { signal })
    return await runSshChannelPrecheck({ precheck, channel, startedAt, signal })
  } catch (error) {
    return failedPrecheckResult(precheck, startedAt, errorMessage(error))
  }
}

export async function runAutomationPrecheck(args: {
  precheck: AutomationPrecheck
  target: AutomationPrecheckExecutionTarget
  /** Extra process env for local prechecks (e.g. bot chat identity for `orca slack`). */
  env?: Readonly<Record<string, string>>
  signal?: AbortSignal
}): Promise<AutomationPrecheckResult> {
  if (args.target.type === 'ssh') {
    return await runSshPrecheck(args.precheck, args.target, args.signal)
  }
  const result = await runLocalPrecheck(args.precheck, args.target, args.env, args.signal)
  if (process.platform !== 'win32' && isHostShuttingDown()) {
    // Leave the interrupted run for restart recovery instead of recording a precheck skip.
    throw new AutomationDispatchCancelledError('Orca stopped before this automation could launch.')
  }
  return result
}
