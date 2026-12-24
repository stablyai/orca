import { spawn, type ChildProcess } from 'node:child_process'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { childProcessHasExited } from '@orca/process-host/process-tree-termination'
import { createPosixGroupTermination } from '@orca/process-host/posix-group-termination'
import { createOutputSink } from '@orca/process-host/bounded-output-sink'
import type { ClientChannel } from 'ssh2'
import type { AutomationPrecheck } from '../../../shared/automations/automation-definition'
import type { AutomationPrecheckResult } from '../../../shared/automations/history/automation-run'
import { MAX_AUTOMATION_PRECHECK_OUTPUT_CHARS } from '../../../shared/automations/launch/automation-precheck'
import { getSshConnectionManager } from '../../ssh/targets/ssh-target-registry'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { admitSelfInitiatedTreeKill } from '../../pty/process-retirement/own-chromium-tree-kill-guard'
import { errorMessage } from '../../../shared/errors/error-message'
import { sliceTailAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'
import { resolveHookCommand } from '../../workspace-hooks/windows-hook-command'
import {
  decodeShellOutputTail,
  decodeWindowsShellOutput
} from '../../windows/windows-shell-output-decoding'

type AutomationPrecheckExecutionTarget =
  | {
      type: 'local'
      cwd: string
      /** Throws to refuse; runs after preparation, right before the process starts. */
      admit?: () => void | Promise<void>
    }
  | { type: 'ssh'; cwd: string; connectionId: string }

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

export function failedPrecheckResult(
  precheck: AutomationPrecheck,
  startedAt: number,
  error: string
): AutomationPrecheckResult {
  return createPrecheckResult({
    precheck,
    startedAt,
    stdout: { content: '', truncated: false },
    stderr: { content: '', truncated: false },
    exitCode: null,
    timedOut: false,
    error
  })
}

export function killWindowsPrecheckProcessTree(child: ChildProcess): void {
  const pid = child.pid
  // An exited root's pid may be reused before close; only the handle kill is safe then.
  if (
    !pid ||
    childProcessHasExited(child) ||
    !admitSelfInitiatedTreeKill({
      pid,
      site: 'automation-precheck-timeout',
      scope: 'win-taskkill-tree'
    })
  ) {
    child.kill()
    return
  }
  try {
    // Shell prechecks can leave descendants running after the root exits.
    const killer = spawn(windowsSystem32Binary('taskkill.exe'), ['/pid', String(pid), '/t', '/f'], {
      stdio: 'ignore',
      windowsHide: true
    })
    killer.on('error', () => child.kill())
    killer.unref()
  } catch {
    child.kill()
  }
}

async function runLocalPrecheck(
  precheck: AutomationPrecheck,
  target: Extract<AutomationPrecheckExecutionTarget, { type: 'local' }>,
  env?: Readonly<Record<string, string>>
): Promise<AutomationPrecheckResult> {
  const startedAt = Date.now()
  try {
    const runner = await resolveHookCommand(precheck.command, { failFast: false })
    try {
      await target.admit?.()
      return await spawnLocalPrecheck(precheck, target, runner.command, startedAt, env)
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
  env?: Readonly<Record<string, string>>
): Promise<AutomationPrecheckResult> {
  const timeoutMs = precheck.timeoutSeconds * 1000
  return new Promise((resolve) => {
    const stdout = createOutputSink(MAX_PRECHECK_OUTPUT_BYTES, 'tail')
    const stderr = createOutputSink(MAX_PRECHECK_OUTPUT_BYTES, 'tail')
    let timedOut = false
    let settled = false
    let timeout: ReturnType<typeof setTimeout> | null = null

    const child = spawn(command, {
      cwd: target.cwd,
      detached: process.platform !== 'win32',
      // Nothing writes precheck input; an open stdin pipe hangs commands that read to EOF.
      stdio: ['ignore', 'pipe', 'pipe'],
      env: env ? { ...process.env, ...env } : process.env,
      shell: true,
      windowsHide: true
    })

    const settle = (exitCode: number | null, error: string | null): void => {
      if (settled) {
        return
      }
      settled = true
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

    const timeoutError = `Precheck timed out after ${precheck.timeoutSeconds}s.`
    // Why: close can come before SIGKILL reaches a member that ignored SIGTERM, or never while a
    // descendant the kill cannot reach holds the pipes, so a timed-out precheck settles on its kill.
    const settleTimedOut = (): void => {
      child.stdout?.destroy()
      child.stderr?.destroy()
      settle(null, timeoutError)
    }
    const posixGroup =
      process.platform === 'win32' ? null : createPosixGroupTermination(child, () => undefined)

    timeout = setTimeout(() => {
      timedOut = true
      if (posixGroup) {
        void posixGroup.stop().then(settleTimedOut)
        return
      }
      killWindowsPrecheckProcessTree(child)
      settleTimedOut()
    }, timeoutMs)

    child.stdout?.on('data', stdout.write)
    child.stderr?.on('data', stderr.write)
    child.on('error', (error) => {
      settle(null, error.message)
    })
    child.on('close', (code) => {
      if (!timedOut) {
        settle(typeof code === 'number' ? code : null, null)
      } else if (posixGroup) {
        posixGroup.close()
      }
    })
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
    let timedOut = false
    let settled = false

    const settle = (exitCode: number | null, error: string | null): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timeout)
      signal?.removeEventListener('abort', onAbort)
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
      timedOut = true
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
      settle(exitCode, timedOut ? `Precheck timed out after ${precheck.timeoutSeconds}s.` : null)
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
    const remoteCommand = `cd ${quotePosixShell(target.cwd)} || exit\n${precheck.command}`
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
  return await runLocalPrecheck(args.precheck, args.target, args.env)
}
