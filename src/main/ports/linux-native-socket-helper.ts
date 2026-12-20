import type { ChildProcess } from 'node:child_process'
import { existsSync, readlinkSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import { PortScanCommandTimeoutError, type NativeSocketRequest } from './port-scan-command-protocol'

const MAX_BYTES = 256 * 1024

export async function runNativeSocketHelper(
  binary: string,
  { input, expiresAt, spawningTask }: NativeSocketRequest,
  activeChildren: Set<ChildProcess>
): Promise<{ stdout: string; spawnMs: number }> {
  const timeout = new PortScanCommandTimeoutError('Native socket listing timed out')
  const start = Date.now()
  if (start >= expiresAt) {
    throw timeout
  }
  if (!existsSync('/proc/thread-self/children')) {
    throw new Error('Cannot identify children of the port worker')
  }
  // A blocked fork can outlast both the caller and the worker queue watchdog.
  let child: ChildProcess
  Atomics.store(spawningTask, 0, Number(basename(readlinkSync('/proc/thread-self'))))
  try {
    child = spawnProcess({
      program: binary,
      args: ['socket-holders'],
      cwd: dirname(binary),
      env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
      detached: false,
      stdio: ['pipe', 'pipe', 'ignore']
    })
  } finally {
    Atomics.store(spawningTask, 0, 0)
  }
  const spawnMs = Date.now() - start
  activeChildren.add(child)
  return new Promise((resolve, reject) => {
    let failure: Error | undefined
    let size = 0
    const chunks: Buffer[] = []
    const fail = (error: Error): void => {
      if (!failure) {
        failure = error
        child.kill('SIGKILL')
      }
    }
    const remaining = expiresAt - Date.now()
    const timer = setTimeout(() => fail(timeout), Math.max(1, Math.min(remaining, 1_000)))
    child.once('error', fail)
    child.stdin?.on('error', fail)
    child.stdout?.on('error', fail)
    child.stdout?.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BYTES) {
        fail(new Error('Native socket listing exceeded output limit'))
      } else {
        chunks.push(chunk)
      }
    })
    child.once('close', (code, signal) => {
      clearTimeout(timer)
      activeChildren.delete(child)
      if (failure || code !== 0 || signal) {
        reject(failure ?? new Error('Native socket listing failed'))
      } else {
        resolve({ stdout: Buffer.concat(chunks).toString('utf8'), spawnMs })
      }
    })
    // A blocked spawn can return after main has already fallen back.
    if (remaining <= 0) {
      fail(timeout)
    } else {
      child.stdin?.end(input)
    }
  })
}
