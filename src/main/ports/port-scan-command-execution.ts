import { execFile, type ChildProcess } from 'node:child_process'
import { closeSync } from 'node:fs'
import { isMainThread } from 'node:worker_threads'
import { spawnProcess } from '@orca/process-host'
import { LSOF_NONBLOCKING_ARGS } from '../../shared/process-observation/lsof-nonblocking-args'
import { psLocaleEnvironment } from '../../shared/process-observation/tables/ps-locale-environment'
import { DarwinNetstatListeners } from './darwin-netstat-listeners'
import { openDarwinPortScanLock } from './darwin-port-scan-lock'
import { listProcSocketHolders } from './linux-proc-socket-holders'
import { runLinuxSocketHolderListing } from './linux-socket-holder-listing'
import {
  DIRECT_LINUX_PORTS,
  PORT_SCAN_COMMAND_TIMEOUT_MS,
  PortScanCommandTimeoutError,
  WATCHDOG_GRACE_MS,
  portScanCommandTimeoutMessage,
  type DarwinPortScanOperation
} from './port-scan-command-protocol'

// Worker-only: EDR hooks can block inline uv_spawn; main-thread imports would reintroduce UI freezes (#11161).

const WATCHDOG_TIMEOUT_MS = PORT_SCAN_COMMAND_TIMEOUT_MS + WATCHDOG_GRACE_MS

const activeChildren = new Set<ChildProcess>()
let stopping = false
let directLinuxPorts = DIRECT_LINUX_PORTS && !isMainThread

function remainingTimeout(deadline: number, limit = PORT_SCAN_COMMAND_TIMEOUT_MS): number {
  return Math.max(1, Math.min(limit, Math.ceil(deadline - performance.now())))
}

/** Measure spawn separately; execution beyond its budget throws PortScanCommandTimeoutError. */
export async function runPortScanCommandInProcess(
  command: string,
  args: string[],
  darwinOperation?: DarwinPortScanOperation,
  linuxSocketInodes?: number[],
  deadline = Infinity
): Promise<{ stdout: string; spawnMs: number }> {
  if (linuxSocketInodes && directLinuxPorts && !stopping) {
    const result = await listProcSocketHolders(linuxSocketInodes, () => stopping).catch(
      () => 'unavailable' as const
    )
    if (!stopping) {
      if (typeof result !== 'string') {
        return { stdout: result.stdout, spawnMs: 0 }
      }
      directLinuxPorts = false
      console.warn(`[workspace-ports] Direct listing ${result}. Using ls for this worker.`)
    }
  }
  if (stopping) {
    throw new Error('Port scanning is shutting down.')
  }
  if (linuxSocketInodes) {
    return runLinuxSocketHolderListing(linuxSocketInodes, (child) => {
      activeChildren.add(child)
      return () => activeChildren.delete(child)
    })
  }
  if (performance.now() >= deadline) {
    throw new Error('Port ownership verification timed out.')
  }
  if (process.platform === 'darwin' && darwinOperation) {
    const fd = openDarwinPortScanLock(darwinOperation)
    if (fd !== null) {
      return runDarwinPortScanCommand(command, args, darwinOperation, fd, deadline)
    }
  }
  return await new Promise((resolve, reject) => {
    let settled = false
    let timer: NodeJS.Timeout | null = null
    let spawnMs = 0
    let child: ChildProcess | undefined

    const settle = (callback: () => void): void => {
      if (settled) {
        return
      }
      settled = true
      if (timer) {
        clearTimeout(timer)
      }
      if (child) {
        activeChildren.delete(child)
      }
      callback()
    }

    const startedAt = Date.now()
    const timeoutMs = remainingTimeout(deadline)
    try {
      child = execFile(
        command,
        args,
        {
          timeout: timeoutMs,
          // Why: Windows runs only `netstat -ano` here, which lists TCP and UDP for IPv4 and IPv6.
          maxBuffer: (process.platform === 'win32' ? 8 : 2) * 1024 * 1024,
          windowsHide: true,
          env: psLocaleEnvironment()
        },
        (error, stdout, stderr) => {
          if (error) {
            // execFile timeout kills the child; use its killed flag to classify the failure.
            const timedOut = (error as { killed?: boolean }).killed === true
            settle(() =>
              reject(
                timedOut
                  ? new PortScanCommandTimeoutError(
                      portScanCommandTimeoutMessage(command, timeoutMs)
                    )
                  : error
              )
            )
            return
          }
          if (process.platform === 'darwin' && darwinOperation === 'listeners' && stderr) {
            settle(() => reject(new Error('Port scan observation is unavailable.')))
            return
          }
          settle(() => resolve({ stdout: String(stdout), spawnMs }))
        }
      )
    } catch (error) {
      settle(() => reject(error))
      return
    }

    // Arm after execFile returns so inline spawn stalls do not consume the execution budget (#11161).
    spawnMs = Date.now() - startedAt
    if (settled || !child) {
      return
    }
    activeChildren.add(child)
    const watchdogMs = remainingTimeout(deadline, WATCHDOG_TIMEOUT_MS)
    timer = setTimeout(() => {
      settle(() => {
        child?.kill()
        reject(new PortScanCommandTimeoutError(portScanCommandTimeoutMessage(command, watchdogMs)))
      })
    }, watchdogMs)
  })
}

function detachChild(child: ChildProcess): void {
  child.stdout?.destroy()
  child.stderr?.destroy()
  child.unref()
}

function isCompletedCwdLsof(command: string, args: string[], stdout: string): boolean {
  const pidList = args[5]
  if (command !== '/usr/sbin/lsof' || !pidList || !/^[1-9]\d*(?:,[1-9]\d*)*$/.test(pidList)) {
    return false
  }
  const expected = ['-O', ...LSOF_NONBLOCKING_ARGS, '-a', '-p', pidList, '-d', 'cwd', '-Fn']
  if (args.length !== expected.length || !expected.every((arg, index) => arg === args[index])) {
    return false
  }
  if (!/^(?:p[1-9]\d*\nfcwd\nn\/[^\n]*\n)*$/.test(stdout)) {
    return false
  }
  const requested = new Set(pidList.split(','))
  return Array.from(stdout.matchAll(/^p(\d+)$/gm)).every((match) => requested.has(match[1]))
}

async function runDarwinPortScanCommand(
  command: string,
  args: string[],
  operation: DarwinPortScanOperation,
  fd: number,
  deadline: number
): Promise<{ stdout: string; spawnMs: number }> {
  let child: ChildProcess
  const startedAt = Date.now()
  try {
    child = spawnProcess({
      program: command,
      args,
      env: psLocaleEnvironment(),
      stdio: [fd, 'pipe', 'pipe']
    })
  } finally {
    closeSync(fd)
  }
  const spawnMs = Date.now() - startedAt
  activeChildren.add(child)
  child.once('exit', () => activeChildren.delete(child))
  return new Promise((resolve, reject) => {
    let settled = false
    let stdout = ''
    let stderr = ''
    const listeners = operation === 'listeners' ? new DarwinNetstatListeners() : null
    const settle = (error?: unknown): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      if (error) {
        try {
          child.kill()
        } catch {
          /* Best effort; the child still owns admission. */
        }
        detachChild(child)
        reject(error)
      } else {
        resolve({ stdout, spawnMs })
      }
    }
    const timeoutMs = remainingTimeout(deadline)
    const timer = setTimeout(
      () =>
        settle(new PortScanCommandTimeoutError(portScanCommandTimeoutMessage(command, timeoutMs))),
      timeoutMs
    )
    child.once('error', (error) => {
      if (!child.pid) {
        activeChildren.delete(child)
      }
      settle(error)
    })
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      if (settled) {
        return
      }
      try {
        if (listeners) {
          listeners.write(chunk)
        } else if (stdout.length + chunk.length <= 2 * 1024 * 1024) {
          stdout += chunk
        } else {
          throw new Error('Port scan output is too large.')
        }
      } catch (error) {
        settle(error)
      }
    })
    child.stderr?.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(0, 4096)
    })
    for (const stream of [child.stdout, child.stderr]) {
      stream?.on('error', (error) => settle(error))
    }
    child.once('close', (code, signal) => {
      if (settled) {
        return
      }
      try {
        const emptyLsof = command === '/usr/sbin/lsof' && code === 1 && stdout === ''
        // A vanished selected PID makes lsof exit 1 after printing the surviving cwd records.
        const completedCwd = code === 1 && isCompletedCwdLsof(command, args, stdout)
        if (
          signal ||
          (stderr && command !== '/usr/sbin/lsof') ||
          (code !== 0 && !emptyLsof && !completedCwd)
        ) {
          throw new Error('Port scan observation is unavailable.')
        }
        if (
          (command === '/usr/sbin/lsof' || command === '/bin/ps') &&
          stdout &&
          !stdout.endsWith('\n')
        ) {
          throw new Error('Incomplete port scan observation.')
        }
        if (listeners) {
          stdout = listeners.finish()
        }
        settle()
      } catch (error) {
        settle(error)
      }
    })
  })
}

/** Signal owned children and detach without waiting for an uninterruptible acquisition. */
export function killActivePortScanCommands(): void {
  stopping = true
  for (const child of activeChildren) {
    try {
      child.kill()
    } catch {
      // Already exited; nothing to reap.
    }
    if (process.platform === 'darwin') {
      detachChild(child)
    }
  }
  if (process.platform !== 'darwin') {
    activeChildren.clear()
  }
}
