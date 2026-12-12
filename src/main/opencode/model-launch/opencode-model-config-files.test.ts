import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { openCodeModelConfigFiles } from './opencode-model-config-files'
import { createAcpModelCatalogProbe } from '../../acp/discovery/acp-model-catalog-probe'
import { acpLaunchSpecFor } from '../../acp/launch/acp-launch-registry'
import type { AcpLaunchSpec } from '../../acp/launch/acp-launch-contract'
import type { OpenCodeAgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'

const accountHome: OpenCodeAgentSessionAccountHome = {
  kind: 'opencode',
  locator: { kind: 'unmanaged' }
}

it.each(['opencode', 'opencode2'])(
  're-stamps the %s catalog when an OpenCode config file it reads changes',
  async (agent) => {
    const root = await mkdtemp(join(tmpdir(), 'orca-opencode-catalog-stamp-'))
    try {
      const home = join(root, 'home')
      const workspace = join(root, 'work', 'repo')
      const executable = join(root, process.platform === 'win32' ? `${agent}.cmd` : agent)
      const explicitConfig = join(root, 'explicit.json')
      await mkdir(workspace, { recursive: true })
      await writeFile(executable, '', { mode: 0o755 })
      const registered = acpLaunchSpecFor(agent)
      if (!registered) {
        throw new Error(`${agent} has no ACP launch spec`)
      }
      // Unit tests have no managed-account service; the unmanaged account passes the environment through.
      const spec: AcpLaunchSpec = {
        ...registered,
        account: { ...registered.account, environment: (_home, env) => ({ ...env }) }
      }
      const probe = createAcpModelCatalogProbe(spec, {
        dataDirectory: join(root, 'data'),
        homePath: home,
        resolveEnvironment: async () => ({
          PATH: root,
          XDG_CONFIG_HOME: join(home, '.config'),
          OPENCODE_CONFIG: explicitConfig,
          OPENCODE_CONFIG_DIR: join(root, 'config-dir')
        }),
        resolveCommand: () => executable
      })
      const stamp = async () =>
        (await probe.resolve?.(accountHome, workspace, 'snapshot'))?.inputStamp

      const initial = await stamp()
      expect(await stamp()).toBe(initial)

      const edits = [
        join(home, '.config', 'opencode', 'opencode.jsonc'),
        join(home, '.config', 'opencode', 'opencode.json'),
        join(root, 'config-dir', 'opencode.json'),
        explicitConfig,
        join(root, 'work', 'opencode.json'),
        join(workspace, 'opencode.jsonc'),
        join(workspace, '.opencode', 'opencode.json')
      ]
      let previous = initial
      for (const file of edits) {
        await mkdir(join(file, '..'), { recursive: true })
        await writeFile(file, '{"provider":{"local":{"models":{"a":{}}}}}')
        const next = await stamp()
        expect(next, file).not.toBe(previous)
        // Rewriting identical bytes is not a change.
        await writeFile(file, '{"provider":{"local":{"models":{"a":{}}}}}')
        expect(await stamp(), file).toBe(next)
        previous = next
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)

it('resolves relative OPENCODE_CONFIG and OPENCODE_CONFIG_DIR against input.directory', () => {
  const workspace = join(tmpdir(), 'orca-opencode-rel', 'work', 'repo')
  const files = openCodeModelConfigFiles({
    env: {
      OPENCODE_CONFIG: './custom/opencode.json',
      OPENCODE_CONFIG_DIR: '../shared-config'
    },
    homePath: join(tmpdir(), 'orca-opencode-rel', 'home'),
    directory: workspace
  })
  expect(files).toContain(join(workspace, 'custom', 'opencode.json'))
  expect(files).toContain(
    join(tmpdir(), 'orca-opencode-rel', 'work', 'shared-config', 'opencode.json')
  )
  expect(files).toContain(
    join(tmpdir(), 'orca-opencode-rel', 'work', 'shared-config', 'opencode.jsonc')
  )
})
