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
import { resolveHookCommand } from '../../workspace-hooks/windows-hook-command'
import { decodeWindowsShellOutput } from '../../windows/windows-shell-output-decoding'
import { buildPrecheckEnv, decodeByteTail, type TailBuffer } from './precheck-env'

type AutomationPrecheckExecutionTarget =
  | { type: 'local'; cwd: string }
  | { type: 'ssh'; cwd: string; connectionId: string }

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
  scrubBotTokens = false,
  maxOutputChars = MAX_AUTOMATION_PRECHECK_OUTPUT_CHARS
): Promise<AutomationPrecheckResult> {
  const startedAt = Date.now()
  try {
    const runner = await resolveHookCommand(precheck.command, { failFast: false })
    try {
      return await spawnLocalPrecheck(
        precheck,
        target,
        runner.command,
        startedAt,
        scrubBotTokens,
        maxOutputChars
      )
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
  scrubBotTokens = false,
  maxOutputChars = MAX_AUTOMATION_PRECHECK_OUTPUT_CHARS
): Promise<AutomationPrecheckResult> {
  const timeoutMs = precheck.timeoutSeconds * 1000
  const maxBytes = maxOutputChars * 4
  return new Promise((resolve) => {
    const stdout = createOutputSink(maxBytes, 'tail')
    const stderr = createOutputSink(maxBytes, 'tail')
    let timedOut = false
    let settled = false
    let timeout: ReturnType<typeof setTimeout> | null = null

    const child = spawn(command, {
      cwd: target.cwd,
      detached: process.platform !== 'win32',
      env: scrubBotTokens ? buildPrecheckEnv(process.env, true) : process.env,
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
          stdout: decodeByteTail(stdout, decodeWindowsShellOutput, maxOutputChars),
          stderr: decodeByteTail(stderr, decodeWindowsShellOutput, maxOutputChars),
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
  maxOutputChars?: number
}): Promise<AutomationPrecheckResult> {
  const {
    precheck,
    channel,
    startedAt,
    signal,
    maxOutputChars = MAX_AUTOMATION_PRECHECK_OUTPUT_CHARS
  } = args
  const timeoutMs = precheck.timeoutSeconds * 1000
  const maxBytes = maxOutputChars * 4
  return new Promise((resolve) => {
    const stdout = createOutputSink(maxBytes, 'tail')
    const stderr = createOutputSink(maxBytes, 'tail')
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
          stdout: decodeByteTail(stdout, decodeUtf8, maxOutputChars),
          stderr: decodeByteTail(stderr, decodeUtf8, maxOutputChars),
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
  signal?: AbortSignal,
  maxOutputChars = MAX_AUTOMATION_PRECHECK_OUTPUT_CHARS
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
    return await runSshChannelPrecheck({ precheck, channel, startedAt, signal, maxOutputChars })
  } catch (error) {
    return failedPrecheckResult(precheck, startedAt, errorMessage(error))
  }
}

export async function runAutomationPrecheck(args: {
  precheck: AutomationPrecheck
  target: AutomationPrecheckExecutionTarget
  signal?: AbortSignal
  scrubBotTokens?: boolean
  maxOutputChars?: number
}): Promise<AutomationPrecheckResult> {
  const maxOutputChars = args.maxOutputChars ?? MAX_AUTOMATION_PRECHECK_OUTPUT_CHARS
  if (args.target.type === 'ssh') {
    return await runSshPrecheck(args.precheck, args.target, args.signal, maxOutputChars)
  }
  return await runLocalPrecheck(
    args.precheck,
    args.target,
    args.scrubBotTokens === true,
    maxOutputChars
  )
}
