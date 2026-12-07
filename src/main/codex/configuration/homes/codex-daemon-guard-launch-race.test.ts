import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { expect, it, vi } from 'vitest'
import { createCodexRuntimeHomeLaunchPreparation } from './codex-runtime-home-launch-preparation'
import { createCodexSessionResumeLaunchPreparation } from '../../history/resume/codex-session-resume-launch-preparation'
import { runExclusivelyForCodexTrustConfig } from '../../trust/toml/codex-trust-config-mutation-queue'

vi.mock('electron', () => ({ app: {} }))
vi.mock('../../hooks/installation/hook-service', () => ({
  codexHookService: {
    prepareRuntimeHomeForLaunch: async () => ({ state: 'ready' }),
    installForLaunchPrep: async () => {},
    refreshRuntimeUserHooksForLaunchPrep: async () => {}
  }
}))
vi.mock('./codex-windows-sandbox-read-grant', () => ({
  grantCodexSandboxReadOnManagedHome: async () => {}
}))
vi.mock('../../trust/project-trust/codex-project-trust-worker-spawn', async () => ({
  spawnCodexProjectTrustWorker: (
    await import('../../trust/project-trust/codex-project-trust-worker.test-fixture')
  ).codexProjectTrustTestWorker.factory
}))

it('hands a long Codex home to launch and resume with its daemon guard applied after the owner writes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-daemon-guard-'))
  const runtimeHomePath = join(root, 'long-home-'.repeat(10))
  const systemHomePath = join(root, 'system')
  const configPath = join(runtimeHomePath, 'config.toml')
  const homes = { runtimeHomePath, systemHomePath }
  const prepareLaunch = createCodexRuntimeHomeLaunchPreparation({
    getRuntimeHome: () => ({
      async prepareForCodexLaunchAsync(_target, _env, options) {
        options?.deferConfigSync?.(homes)
        return runtimeHomePath
      }
    }),
    getSettings: () => undefined
  })
  const { prepareCodexPinnedLaunchHome } = createCodexSessionResumeLaunchPreparation({
    getRuntimeHome: () => null,
    getSettings: () => undefined
  })

  try {
    mkdirSync(runtimeHomePath)
    mkdirSync(systemHomePath)
    for (const prepare of [
      () => prepareLaunch(),
      () => prepareCodexPinnedLaunchHome(runtimeHomePath, systemHomePath)
    ]) {
      writeFileSync(configPath, 'model = "old"\n')
      const release = Promise.withResolvers<void>()
      const write = runExclusivelyForCodexTrustConfig(configPath, async () => {
        await release.promise
        writeFileSync(configPath, 'model = "latest"\n')
      })
      const launchConfig = prepare().then(() => readFileSync(configPath, 'utf8'))
      await setImmediate()
      release.resolve()
      const contents = await launchConfig
      await write
      expect.soft(contents).toContain('model = "latest"')
      expect.soft(contents).toContain('daemon_auto_start = false')
    }
  } finally {
    rmSync(root, { force: true, recursive: true })
  }
})
