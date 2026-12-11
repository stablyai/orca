import { spawn, type ChildProcess } from 'node:child_process'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { childProcessHasExited } from '@orca/process-host/process-tree-termination'
import { createPosixGroupTermination } from '@orca/process-host/posix-group-termination'
import { createOutputSink } from '@orca/process-host/bounded-output-sink'
import type { ClientChannel } from 'ssh2'
import type { AutomationPrecheck } from '../../../shared/automations/automation-definition'
import type { AutomationPrecheckResult } from '../../../shared/automations/history/automation-run'
import {
  isValidAutomationPrecheckInvocation,
  MAX_AUTOMATION_PRECHECK_OUTPUT_CHARS,
  PRECHECK_IDENTITY_INVALID_ERROR,
  PRECHECK_START_FAILED_ERROR,
  type AutomationPrecheckInvocation
} from '../../../shared/automations/launch/automation-precheck'
import { getSshConnectionManager } from '../../ssh/targets/ssh-target-registry'
import {
  buildAutomationPrecheckEnv,
  buildSshAutomationPrecheckCommand
} from './precheck-invocation-binding'
import { admitSelfInitiatedTreeKill } from '../../pty/process-retirement/own-chromium-tree-kill-guard'
import { errorMessage } from '../../../shared/errors/error-message'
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

type TailBuffer = {
  content: string
  truncated: boolean
}

function appendTail(buffer: TailBuffer, chunk: string): TailBuffer {
  const content = `${buffer.content}${chunk}`
  if (content.length <= MAX_AUTOMATION_PRECHECK_OUTPUT_CHARS) {
    return { ...buffer, content }
  }
  return {
    content: content.slice(-MAX_AUTOMATION_PRECHECK_OUTPUT_CHARS),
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

export { buildAutomationPrecheckEnv, buildSshAutomationPrecheckCommand }

function runLocalPrecheck(
  precheck: AutomationPrecheck,
  target: Extract<AutomationPrecheckExecutionTarget, { type: 'local' }>,
  invocation: AutomationPrecheckInvocation
): Promise<AutomationPrecheckResult> {
  const startedAt = Date.now()
  const timeoutMs = precheck.timeoutSeconds * 1000
  const env = buildAutomationPrecheckEnv(process.env, invocation)
  let child: ChildProcess
  try {
    child = spawn(precheck.command, {
      cwd: target.cwd,
      detached: process.platform !== 'win32',
      env,
      shell: true,
      windowsHide: true
    })
  } catch {
    return Promise.resolve(failedPrecheckResult(precheck, startedAt, PRECHECK_START_FAILED_ERROR))
  }
  return new Promise((resolve) => {
    const stdout = createOutputSink(MAX_PRECHECK_OUTPUT_BYTES, 'tail')
    const stderr = createOutputSink(MAX_PRECHECK_OUTPUT_BYTES, 'tail')
    let timedOut = false
    let settled = false
    let timeout: ReturnType<typeof setTimeout> | null = null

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
}): Promise<AutomationPrecheckResult> {
  const { precheck, channel, startedAt } = args
  const timeoutMs = precheck.timeoutSeconds * 1000
  return new Promise((resolve) => {
    const stdout = createOutputSink(MAX_PRECHECK_OUTPUT_BYTES, 'tail')
    const stderr = createOutputSink(MAX_PRECHECK_OUTPUT_BYTES, 'tail')
    let exitCode: number | null = null
    let timedOut = false
    let settled = false
    let timeout: ReturnType<typeof setTimeout> | null = null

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
          stdout: decodeByteTail(stdout, decodeUtf8),
          stderr: decodeByteTail(stderr, decodeUtf8),
          exitCode,
          timedOut,
          error
        })
      )
    }

    timeout = setTimeout(() => {
      timedOut = true
      channel.close()
    }, timeoutMs)

    const fail = (error: Error): void => {
      settle(null, error.message)
    }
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
  })
}

async function runSshPrecheck(
  precheck: AutomationPrecheck,
  target: Extract<AutomationPrecheckExecutionTarget, { type: 'ssh' }>,
  invocation: AutomationPrecheckInvocation
): Promise<AutomationPrecheckResult> {
  const startedAt = Date.now()
  const manager = getSshConnectionManager()
  const connection = manager?.getConnection(target.connectionId)
  if (!connection || connection.getState().status !== 'connected') {
    return failedPrecheckResult(precheck, startedAt, 'SSH target is not connected.')
  }
  try {
    const remoteCommand = buildSshAutomationPrecheckCommand(
      target.cwd,
      precheck.command,
      invocation
    )
    const channel = await connection.execWithClosedStdin(remoteCommand)
    return await runSshChannelPrecheck({ precheck, channel, startedAt })
  } catch (error) {
    return failedPrecheckResult(precheck, startedAt, errorMessage(error))
  }
}

export async function runAutomationPrecheck(args: {
  precheck: AutomationPrecheck
  target: AutomationPrecheckExecutionTarget
  invocation: AutomationPrecheckInvocation
}): Promise<AutomationPrecheckResult> {
  if (!isValidAutomationPrecheckInvocation(args.invocation)) {
    return failedPrecheckResult(args.precheck, Date.now(), PRECHECK_IDENTITY_INVALID_ERROR)
  }
  if (args.target.type === 'ssh') {
    return await runSshPrecheck(args.precheck, args.target, args.invocation)
  }
  return await runLocalPrecheck(args.precheck, args.target, args.invocation)
}
