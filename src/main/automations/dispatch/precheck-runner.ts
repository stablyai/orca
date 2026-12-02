import { spawn, type ChildProcess } from 'node:child_process'
import type { TaskkillRoot } from '../../git/command-runner/process-capture/spawned-command-tree-kill'
import {
  childProcessHasExited,
  processGroupExists
} from '@orca/process-host/process-tree-termination'
import { createOutputSink } from '@orca/process-host/bounded-output-sink'
import type { ClientChannel } from 'ssh2'
import type { AutomationPrecheck } from '../../../shared/automations/automation-definition'
import type { AutomationPrecheckResult } from '../../../shared/automations/history/automation-run'
import { MAX_AUTOMATION_PRECHECK_OUTPUT_CHARS } from '../../../shared/automations/launch/automation-precheck'
import { getSshConnectionManager } from '../../ssh/targets/ssh-target-registry'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { admitSelfInitiatedTreeKill } from '../../pty/process-retirement/own-chromium-tree-kill-guard'
import {
  runWindowsTaskkillTree,
  WINDOWS_PROCESS_TREE_KILL_TIMEOUT_MS
} from '../../pty/process-retirement/windows-process-tree-kill'
import { errorMessage } from '../../../shared/errors/error-message'
import { decodeWindowsShellOutput } from '../../windows/windows-shell-output-decoding'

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

// Decode once at the end so cmd.exe messages can be decoded in its code page.
function decodeByteTail(sink: ReturnType<typeof createOutputSink>): TailBuffer {
  const bytes = sink.buffer()
  const truncated = sink.truncated()
  let start = 0
  // Drop the rest of a UTF-8 character the cut split, or its whole line would fail UTF-8 and decode as OEM.
  while (truncated && start < 3 && (bytes[start] & 0xc0) === 0x80) {
    start++
  }
  return appendTail({ content: '', truncated }, decodeWindowsShellOutput(bytes.subarray(start)))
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

const POSIX_FORCE_KILL_AFTER_MS = 2_000
const POSIX_GROUP_CHECK_MS = 100

export function killLocalPrecheckProcessTree(
  child: Pick<ChildProcess, 'pid' | 'kill'> & TaskkillRoot,
  onPosixGroupEnded?: () => void
): void {
  const pid = child.pid
  if (!pid) {
    child.kill()
    return
  }

  if (process.platform === 'win32') {
    // An exited root's pid may be reused before close; only the handle kill is safe then.
    if (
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
    // Shell prechecks can leave descendants running after the root exits.
    void runWindowsTaskkillTree(pid, WINDOWS_PROCESS_TREE_KILL_TIMEOUT_MS, child).then(
      (treeEnded) => {
        if (!treeEnded) {
          child.kill()
        }
      }
    )
    return
  }

  try {
    process.kill(-pid, 'SIGTERM')
  } catch (error) {
    child.kill()
    // The group is already gone, so its id may name another group by the first check.
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ESRCH') {
      onPosixGroupEnded?.()
      return
    }
  }

  // A member that ignored SIGTERM gets SIGKILL, but a group already gone never does: its id may name another group by then.
  let checksLeft = POSIX_FORCE_KILL_AFTER_MS / POSIX_GROUP_CHECK_MS
  const escalate = (): void => {
    if (!processGroupExists(pid)) {
      onPosixGroupEnded?.()
      return
    }
    if (--checksLeft > 0) {
      setTimeout(escalate, POSIX_GROUP_CHECK_MS).unref?.()
      return
    }
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {
      /* Ignore errors from the final best-effort group kill. */
    }
    onPosixGroupEnded?.()
  }
  setTimeout(escalate, POSIX_GROUP_CHECK_MS).unref?.()
}

function runLocalPrecheck(
  precheck: AutomationPrecheck,
  target: Extract<AutomationPrecheckExecutionTarget, { type: 'local' }>
): Promise<AutomationPrecheckResult> {
  const startedAt = Date.now()
  const timeoutMs = precheck.timeoutSeconds * 1000
  return new Promise((resolve) => {
    const stdout = createOutputSink(MAX_PRECHECK_OUTPUT_BYTES, 'tail')
    const stderr = createOutputSink(MAX_PRECHECK_OUTPUT_BYTES, 'tail')
    let timedOut = false
    let settled = false
    let timeout: ReturnType<typeof setTimeout> | null = null

    const child = spawn(precheck.command, {
      cwd: target.cwd,
      detached: process.platform !== 'win32',
      env: process.env,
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
          stdout: decodeByteTail(stdout),
          stderr: decodeByteTail(stderr),
          exitCode,
          timedOut,
          error
        })
      )
    }

    timeout = setTimeout(() => {
      timedOut = true
      // Why: an orphan no kill reaches (Windows `start /b`, a POSIX new session) can hold the pipes. Windows settles
      // on the root's exit; POSIX once the group escalation is done, so its SIGKILL reaches members first.
      const releaseAndSettle = (): void => {
        child.stdout?.destroy()
        child.stderr?.destroy()
        settle(null, `Precheck timed out after ${precheck.timeoutSeconds}s.`)
      }
      killLocalPrecheckProcessTree(child, releaseAndSettle)
      if (process.platform === 'win32' && childProcessHasExited(child)) {
        releaseAndSettle()
      } else if (process.platform === 'win32') {
        child.once('exit', releaseAndSettle)
      }
    }, timeoutMs)

    child.stdout?.on('data', stdout.write)
    child.stderr?.on('data', stderr.write)
    child.on('error', (error) => {
      settle(null, error.message)
    })
    child.on('close', (code) => {
      // Once timed out, only the kill path settles: POSIX pipes can close before the group SIGKILL.
      if (!timedOut) {
        settle(typeof code === 'number' ? code : null, null)
      }
    })
  })
}

function runSshChannelPrecheck(args: {
  precheck: AutomationPrecheck
  channel: ClientChannel
  startedAt: number
}): Promise<AutomationPrecheckResult> {
  const { precheck, channel, startedAt } = args
  const timeoutMs = precheck.timeoutSeconds * 1000
  return new Promise((resolve) => {
    let stdout: TailBuffer = { content: '', truncated: false }
    let stderr: TailBuffer = { content: '', truncated: false }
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
        createPrecheckResult({ precheck, startedAt, stdout, stderr, exitCode, timedOut, error })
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
    channel.on('data', (data: Buffer | string) => {
      stdout = appendTail(stdout, data.toString())
    })
    channel.stderr.on('data', (data: Buffer | string) => {
      stderr = appendTail(stderr, data.toString())
    })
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
  target: Extract<AutomationPrecheckExecutionTarget, { type: 'ssh' }>
): Promise<AutomationPrecheckResult> {
  const startedAt = Date.now()
  const manager = getSshConnectionManager()
  const connection = manager?.getConnection(target.connectionId)
  if (!connection || connection.getState().status !== 'connected') {
    return failedPrecheckResult(precheck, startedAt, 'SSH target is not connected.')
  }
  try {
    const remoteCommand = `cd ${quotePosixShell(target.cwd)} && ${precheck.command}`
    const channel = await connection.execWithClosedStdin(remoteCommand)
    return await runSshChannelPrecheck({ precheck, channel, startedAt })
  } catch (error) {
    return failedPrecheckResult(precheck, startedAt, errorMessage(error))
  }
}

export async function runAutomationPrecheck(args: {
  precheck: AutomationPrecheck
  target: AutomationPrecheckExecutionTarget
}): Promise<AutomationPrecheckResult> {
  if (args.target.type === 'ssh') {
    return await runSshPrecheck(args.precheck, args.target)
  }
  return await runLocalPrecheck(args.precheck, args.target)
}
