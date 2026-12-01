import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import type * as NodeOs from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createCodexRuntimeHomeLaunchPreparation } from './codex-runtime-home-launch-preparation'

const { homeDirectory } = vi.hoisted(() => ({ homeDirectory: vi.fn<() => string>() }))
vi.mock('node:os', async (load) => ({
  ...(await load<typeof NodeOs>()),
  homedir: homeDirectory
}))
vi.mock('../../trust/project-trust/codex-project-trust-worker-client', () => ({
  prepareCodexChatAccountOffMain: async () => {}
}))
vi.mock('../../hooks/installation/hook-service', () => ({
  codexHookService: { prepareRuntimeHomeForLaunch: async () => ({ state: 'uninstalled' }) }
}))

let fixture: string | undefined
afterEach(async () => {
  vi.unstubAllEnvs()
  if (fixture) {
    await rm(fixture, { recursive: true, force: true })
  }
})

it('applies a system config edit to the scoped managed home before the next launch', async () => {
  fixture = await mkdtemp(join(tmpdir(), 'orca-codex-launch-home-'))
  homeDirectory.mockReturnValue(fixture)
  vi.stubEnv('ORCA_USER_DATA_PATH', fixture)
  const system = join(fixture, '.codex')
  const managed = join(fixture, 'managed')
  await mkdir(system)
  await mkdir(managed)
  const systemConfig = join(system, 'config.toml')
  const managedConfig = join(managed, 'config.toml')
  await writeFile(managedConfig, 'model = "earlier-model"\n')
  await writeFile(systemConfig, 'model = "earlier-model"\n')
  const prepare = createCodexRuntimeHomeLaunchPreparation({
    getSettings: () => undefined,
    getRuntimeHome: () => ({
      prepareForCodexLaunchAsync: async () => null,
      resolveCodexAccountHomeForChat: () => managed
    })
  })
  const launch = () => prepare(undefined, undefined, undefined, { kind: 'managed', id: 'b' })
  await launch()
  await writeFile(systemConfig, 'model = "updated-model"\n')
  expect(await launch()).toBe(managed)
  expect(await readFile(managedConfig, 'utf8')).toContain('model = "updated-model"')
  expect(await readFile(systemConfig, 'utf8')).toBe('model = "updated-model"\n')
})
