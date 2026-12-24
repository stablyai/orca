import type * as ChildProcessModule from 'node:child_process'
import { PassThrough } from 'node:stream'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { vi } from 'vitest'

// Consumers may mock spawn without exporting the ChildProcess constructor.
const { ChildProcess: NodeChildProcess } = process.getBuiltinModule('node:child_process')

class FakeSpawnedChild extends NodeChildProcess {
  override pid: number
  override stdin = new PassThrough()
  override stdout = new PassThrough()
  override stderr = new PassThrough()
  override stdio: ChildProcessWithoutNullStreams['stdio'] = [
    this.stdin,
    this.stdout,
    this.stderr,
    null,
    null
  ]
  override kill = vi.fn((_signal?: NodeJS.Signals | number) => true)
  override unref = vi.fn<() => void>()

  constructor(pid: number) {
    super()
    this.pid = pid
  }
}

/** Stream cleanup must not imply child exit; tests explicitly emit exit/close. */
export function createFakeSpawnedChild(pid = 4321) {
  return new FakeSpawnedChild(pid)
}

export function createFakePipedChild(pid = 4321) {
  return createFakeSpawnedChild(pid)
}

export function completeFakeSpawn(
  child: ChildProcessModule.ChildProcess,
  result: { stdout?: string; stderr?: string; code?: number } = {}
): void {
  if (result.stdout) {
    child.stdout?.emit('data', Buffer.from(result.stdout))
  }
  if (result.stderr) {
    child.stderr?.emit('data', Buffer.from(result.stderr))
  }
  const code = result.code ?? 0
  child.emit('exit', code, null)
  child.emit('close', code, null)
}
