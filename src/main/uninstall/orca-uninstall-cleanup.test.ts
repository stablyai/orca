import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  buildOrcaUninstallPlan,
  type OrcaUninstallHost,
  runOrcaUninstallStep
} from './orca-uninstall-cleanup'
import { hasChangedUninstallDestructiveTargets } from './orca-uninstall-plan-diff'

vi.mock('../agent-hooks/installation/managed-agent-hook-controls', () => ({
  getManagedAgentHookStatuses: async () => [],
  removeManagedAgentHooks: async () => []
}))

const marker = '// @orca-managed-pi-extension'
const homes: string[] = []

afterEach(async () => {
  vi.unstubAllEnvs()
  for (const dir of homes.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

async function pluginHost() {
  const homeDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-uninstall-')))
  homes.push(homeDir)
  vi.stubEnv('XDG_CONFIG_HOME', homeDir)
  const unexpected = async (): Promise<never> => {
    throw new Error('Unexpected uninstall step')
  }
  const host: OrcaUninstallHost = {
    homeDir,
    uid: 1000,
    platform: process.platform,
    userDataPath: join(homeDir, 'data'),
    identity: {
      installKind: 'unknown',
      appPath: null,
      removeAppCommand: null,
      otherOrcaBuildName: null
    },
    removeCli: unexpected,
    removeHostHooks: unexpected,
    stopTerminalDaemon: unexpected,
    getCliStatus: async () => null,
    listHosts: async () => [],
    listTerminalDaemonTargets: async () => [],
    runServiceManager: async () => ({ code: 1, out: '' }),
    disableAgentStatusHooks: async () => {}
  }
  const extensions = join(homeDir, '.pi', 'agent', 'extensions')
  await mkdir(dirname(extensions), { recursive: true })
  return { host, extensions }
}

it('keeps a new marked extension of an already approved agent on uninstall retry', async () => {
  const { host, extensions } = await pluginHost()
  const approved = join(extensions, 'orca-prefill.ts')
  const added = join(extensions, 'orca-agent-status.ts')
  await mkdir(extensions)
  await writeFile(approved, marker)
  const plan = await buildOrcaUninstallPlan(host)
  await writeFile(added, marker)
  const result = await runOrcaUninstallStep(plan, 'agent-hooks', host, ['pi'])
  expect(result.agents[0]).toMatchObject({ state: 'error', targetChange: 'hook-paths' })
  expect(await readFile(added, 'utf8')).toBe(marker)
  await rm(added)
  const retry = await runOrcaUninstallStep(result, 'agent-hooks', host, ['pi'])
  expect(retry.agents[0].state).toBe('removed')
  expect(retry.agents[0].targetChange).toBeUndefined()
  await expect(readFile(approved)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('retains a listed OpenCode plugin with unreadable config without blocking Pi cleanup', async () => {
  const { host, extensions } = await pluginHost()
  const config = join(host.homeDir, 'opencode')
  const plugin = join(config, 'plugins', 'orca-opencode-status-tui', 'tui.js')
  const pi = join(extensions, 'orca-prefill.ts')
  await mkdir(dirname(plugin), { recursive: true })
  await writeFile(plugin, 'process.env.ORCA_AGENT_HOOK_PORT')
  await mkdir(join(config, 'tui.jsonc'))
  await mkdir(extensions)
  await writeFile(pi, marker)
  const plan = await buildOrcaUninstallPlan(host)
  expect(plan.agents).toMatchObject([
    { agent: 'opencode', state: 'error', detail: expect.stringContaining('tui.jsonc') },
    { agent: 'pi', state: 'present' }
  ])
  const failed = await runOrcaUninstallStep(plan, 'agent-hooks', host, ['opencode'])
  expect(failed.agents[0].state).toBe('error')
  const retry = await runOrcaUninstallStep(failed, 'agent-hooks', host, ['pi'])
  expect(retry.agents[1].state).toBe('removed')
  await expect(readFile(pi)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await readFile(plugin, 'utf8')).toBe('process.env.ORCA_AGENT_HOOK_PORT')
})

it('requires confirmation again if the Pi extensions link now points at another marked copy', async () => {
  const { host, extensions } = await pluginHost()
  const before = join(host.homeDir, 'before')
  const after = join(host.homeDir, 'after')
  for (const dir of [before, after]) {
    await mkdir(dir)
    await writeFile(join(dir, 'orca-prefill.ts'), marker)
  }
  await symlink(before, extensions, 'junction')
  const approved = await buildOrcaUninstallPlan(host)
  await rm(extensions, { recursive: true })
  await symlink(after, extensions, 'junction')
  expect(hasChangedUninstallDestructiveTargets(approved, await buildOrcaUninstallPlan(host))).toBe(
    true
  )
  const retry = await runOrcaUninstallStep(approved, 'agent-hooks', host, ['pi'])
  expect(retry.agents[0]).toMatchObject({ state: 'error', targetChange: 'hook-paths' })
  expect(await readFile(join(after, 'orca-prefill.ts'), 'utf8')).toBe(marker)
  expect(await readFile(join(before, 'orca-prefill.ts'), 'utf8')).toBe(marker)
})
