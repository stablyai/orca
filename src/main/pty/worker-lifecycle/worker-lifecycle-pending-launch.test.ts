import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as appEnvironment from '../../../shared/app-lifecycle/app-environment'
import * as policy from './worker-lifecycle-codex-policy'
import { createOrchestrationRpcHarness } from '../../runtime/rpc/methods/orchestration/rpc-test-harness'
import {
  captureWorkerLifecycleLaunch,
  createWorkerLifecyclePendingLaunch
} from './worker-lifecycle-pending-launch'

const directories: string[] = []
const pendingLaunches: ReturnType<typeof createWorkerLifecyclePendingLaunch>[] = []
const harness = createOrchestrationRpcHarness()

afterEach(() => {
  for (const pending of pendingLaunches.splice(0)) {
    pending.close()
  }
  vi.useRealTimers()
  vi.restoreAllMocks()
  harness.cleanup()
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function fixture() {
  const directory = realpathSync(mkdtempSync('/var/tmp/orca-pl-'))
  directories.push(directory)
  const cwd = join(directory, 'project')
  const profile = join(directory, 'profile')
  const home = join(directory, 'home')
  const bin = join(directory, 'bin')
  for (const path of [cwd, profile, home, bin]) {
    mkdirSync(path)
  }
  writeFileSync(join(cwd, '.git'), 'gitdir: fixture\n')
  for (const path of [join(bin, 'codex'), join(bin, 'orca-worker-lifecycle')]) {
    writeFileSync(path, Buffer.from([0xcf, 0xfa, 0xed, 0xfe]))
    chmodSync(path, 0o700)
  }
  vi.spyOn(appEnvironment, 'hasAppEnvironment').mockReturnValue(true)
  vi.spyOn(appEnvironment, 'getAppEnvironment').mockReturnValue({
    getPath: (name) => (name === 'exe' ? join(bin, 'orca') : profile),
    getAppPath: () => directory,
    getVersion: () => 'test',
    isPackaged: () => false,
    onWillQuit() {},
    exit() {},
    getAppMetrics: () => []
  })
  vi.spyOn(policy, 'assertWorkerLifecycleCodexPolicy').mockResolvedValue(undefined)
  const pending = createWorkerLifecyclePendingLaunch()
  pendingLaunches.push(pending)
  const input: Parameters<typeof captureWorkerLifecycleLaunch>[0] = {
    command:
      'codex -a on-request -s workspace-write -c sandbox_workspace_write.network_access=false',
    shell: 'posix',
    shellOverride: '/bin/zsh',
    env: { PATH: bin, CODEX_HOME: home, ORCA_CODEX_HOME: '' },
    cwd,
    executesOnThisHost: true,
    freshTerminal: true,
    customWrapper: false,
    supportedOwner: true,
    sessionId: 'fixture-session',
    paneKey: 'fixture-pane',
    decorateCommand: (command) => command
  }
  return { pending, input, profile }
}

describe.skipIf(process.platform !== 'darwin')('worker lifecycle preselection and deadline', () => {
  it('does not claim a launch under unsupported resolved shells or a failed socket directory', async () => {
    const { pending, input, profile } = fixture()
    await pending.run(async () => {
      await expect(
        captureWorkerLifecycleLaunch({ ...input, supportedOwner: false })
      ).resolves.toBeUndefined()
      for (const shellOverride of [
        '/bin/sh',
        '/bin/tcsh',
        '/opt/homebrew/bin/zsh',
        '/usr/local/bin/fish'
      ]) {
        await expect(
          captureWorkerLifecycleLaunch({ ...input, shellOverride })
        ).resolves.toBeUndefined()
      }
      await expect(
        captureWorkerLifecycleLaunch({
          ...input,
          shellOverride: undefined,
          env: { ...input.env, SHELL: '/bin/sh' }
        })
      ).resolves.toBeUndefined()
      const root = join(profile, 'wl')
      writeFileSync(root, 'occupied')
      await expect(captureWorkerLifecycleLaunch(input)).resolves.toBeUndefined()
      rmSync(root)
      const launch = await captureWorkerLifecycleLaunch(input)
      expect(launch?.plan.socketRoot).toBe(root)
    })
  })

  it('revokes unauthenticated custody at the readiness deadline and never revives it', async () => {
    const { pending, input } = fixture()
    const { runtime } = harness.setup()
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    const launch = await pending.run(() => captureWorkerLifecycleLaunch(input))
    if (!launch) {
      throw new Error('Expected selected fixture lifecycle')
    }
    const revoked: string[] = []
    launch.attach(async (control) => {
      revoked.push(control.action)
    })
    const socketPath = join(launch.plan.socketRoot, 's')
    writeFileSync(socketPath, '')
    launch.onEvent({
      kind: 'ready',
      launchId: launch.plan.launchId,
      sessionId: 'fixture-session',
      incarnationId: 'fixture-generation',
      socketPath,
      broker: { pid: 123, version: 1 }
    })
    const binding = () => ({
      runId: 'run',
      taskId: 'task',
      dispatchId: 'dispatch',
      terminalHandle: 'worker',
      runtimeEpoch: runtime.getRuntimeId(),
      paneKey: 'fixture-pane',
      processIncarnation: 'fixture-session:fixture-generation'
    })
    const activation = pending.activate(runtime, binding, 1_100)
    const rejected = expect(activation).rejects.toThrow('readiness deadline elapsed')
    await vi.advanceTimersByTimeAsync(100)
    await rejected
    expect(revoked).toContain('revoke')
    launch.onEvent({
      kind: 'authenticated',
      launchId: launch.plan.launchId,
      sessionId: 'fixture-session',
      incarnationId: 'fixture-generation',
      codex: { pid: 321, version: 1 }
    })
    await expect(pending.activate(runtime, binding, 1_200)).rejects.toThrow('custody ended')
    expect(revoked).not.toContain('activate')
  })
})
