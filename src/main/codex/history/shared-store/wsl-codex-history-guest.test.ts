import { EventEmitter } from 'node:events'
import type * as FsPromises from 'node:fs/promises'
import { PassThrough } from 'node:stream'
import { expect, it, vi } from 'vitest'
import { openWslHistorySession } from './wsl-codex-history-guest'

const { spawnProcess, runWslProcess, bundleAccess } = vi.hoisted(() => ({
  spawnProcess: vi.fn(),
  runWslProcess: vi.fn(),
  bundleAccess: vi.fn(async () => {})
}))

vi.mock('@orca/process-host', () => ({ spawnProcess }))
vi.mock('node:fs/promises', async (original) => ({
  ...(await original<typeof FsPromises>()),
  access: bundleAccess
}))
vi.mock('../../../wsl/execution/relay-bundle-paths', () => ({
  relayBundleCandidates: () => ['C:/Orca/resources/relay/wsl']
}))
vi.mock('../../../wsl/execution/wsl-pinned-runtime', () => ({
  ensureWslPinnedRuntime: async () => '/home/qa/.cache/node'
}))
vi.mock('../../../wsl/execution/wsl-runner', () => ({ runWslProcess }))
vi.mock('../../../wsl/execution/wsl-executable-path', () => ({
  resolveWslExecutablePathAsync: async () => 'C:/Windows/System32/wsl.exe'
}))
vi.mock('../../../wsl/execution/wsl-interop-spawn-directory', () => ({
  resolveWslInteropSpawnCwdAsync: async () => 'C:/Windows'
}))

function fakeWslChild() {
  const status: { exitCode: number | null; signalCode: null } = { exitCode: null, signalCode: null }
  const child = Object.assign(new EventEmitter(), status, {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdin: new PassThrough()
  })
  return {
    child,
    exit(code: number) {
      child.exitCode = code
      child.emit('exit', code, null)
      child.emit('close', code, null)
    }
  }
}

it('issues no guest prep or spawn after the cached history channel closes before ready', async () => {
  const ready = fakeWslChild()
  const lost = fakeWslChild()
  const startedReady = Promise.withResolvers<void>()
  const startedLost = Promise.withResolvers<void>()
  runWslProcess.mockResolvedValue({ code: 0, stdout: '/orca/history.cjs' })
  spawnProcess
    .mockImplementationOnce(() => {
      startedReady.resolve()
      return ready.child
    })
    .mockImplementationOnce(() => {
      startedLost.resolve()
      return lost.child
    })
    .mockImplementation(() => {
      throw new Error('Unexpected WSL spawn')
    })
  const explicitLaunch = () =>
    openWslHistorySession('orca-qa', async () => {}, new AbortController().signal)

  const warm = explicitLaunch()
  await startedReady.promise
  ready.child.stdout.write('{"id":0,"event":"ready"}\n')
  const session = await warm
  ready.exit(0)
  await session.closed

  const opening = explicitLaunch()
  const failed = opening.catch((error: unknown) => error)
  await startedLost.promise
  const ioBeforeClose = [
    spawnProcess.mock.calls.length,
    runWslProcess.mock.calls.length,
    bundleAccess.mock.calls.length
  ]
  lost.exit(127)
  const error = await failed
  expect([
    spawnProcess.mock.calls.length,
    runWslProcess.mock.calls.length,
    bundleAccess.mock.calls.length
  ]).toEqual(ioBeforeClose)
  expect(error).toMatchObject({ code: 127 })

  const successor = fakeWslChild()
  const startedSuccessor = Promise.withResolvers<void>()
  spawnProcess.mockImplementationOnce(() => {
    startedSuccessor.resolve()
    return successor.child
  })
  const reopened = explicitLaunch()
  await startedSuccessor.promise
  successor.child.stdout.write('{"id":0,"event":"ready"}\n')
  const recovered = await reopened
  successor.exit(0)
  await recovered.closed
  expect(runWslProcess.mock.calls.length).toBe(2)
})
