import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { _resetPreflightCache } from '../../../../preflight/agent-detection'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../dispatcher'
import { PREFLIGHT_METHODS } from './preflight'

vi.mock('../../../../../shared/shell/command-resolution/system-cli-install-dirs', () => ({
  getSystemCliInstallDirectories: () => []
}))
vi.mock('../../../../ipc/command-path/agent-detection-shell-path', () => ({
  hydrateShellPathForAgentDetection: vi.fn(async () => undefined)
}))
vi.mock('../../../../pty/environment/windows-environment-path', () => ({
  mergePersistedWindowsPath: vi.fn(),
  mergePersistedWindowsPathAsync: vi.fn(async () => undefined)
}))
vi.mock('../../../../bitbucket/client', () => ({ getBitbucketAuthStatus: async () => undefined }))
vi.mock('../../../../azure-devops/client', () => ({
  getAzureDevOpsAuthStatus: async () => undefined
}))
vi.mock('../../../../gitea/client', () => ({ getGiteaAuthStatus: async () => undefined }))

afterEach(() => {
  _resetPreflightCache()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

async function writeCli(path: string, name: string, signedIn: boolean): Promise<void> {
  const authExitCode = signedIn ? 0 : 1
  if (process.platform === 'win32') {
    await writeFile(
      join(path, `${name}.cmd`),
      `@echo off\r\nif "%~1"=="--version" exit /b 0\r\nexit /b ${authExitCode}\r\n`
    )
    return
  }
  await writeFile(
    join(path, name),
    `#!/bin/sh\nif [ "$1" = "--version" ]; then exit 0; fi\nexit ${authExitCode}\n`,
    { mode: 0o700 }
  )
}

it('recovers a missing gh and signed-out glab on a later check on the same server', async () => {
  const binPath = await mkdtemp(join(tmpdir(), 'orca-preflight-cli-'))
  onTestFinished(() => rm(binPath, { recursive: true, force: true }))
  vi.stubEnv('PATH', binPath)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(0)
  await Promise.all([writeCli(binPath, 'git', true), writeCli(binPath, 'glab', false)])

  const dispatcher = new RpcDispatcher({
    runtime: new OrcaRuntimeService(),
    methods: PREFLIGHT_METHODS
  })
  const check = () =>
    dispatcher.dispatch({ id: 'check', authToken: 'test', method: 'preflight.check' })
  const unavailable = {
    gh: { installed: false, authenticated: false },
    glab: { installed: true, authenticated: false }
  }
  await expect(check()).resolves.toMatchObject({ ok: true, result: unavailable })

  await Promise.all([writeCli(binPath, 'gh', true), writeCli(binPath, 'glab', true)])
  await expect(check()).resolves.toMatchObject({ ok: true, result: unavailable })

  vi.setSystemTime(30_000)
  await expect(check()).resolves.toMatchObject({
    ok: true,
    result: {
      gh: { installed: true, authenticated: true },
      glab: { installed: true, authenticated: true }
    }
  })
})
