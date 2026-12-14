import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { openCodeModelConfigFiles } from './opencode-model-config-files'
import { createAcpModelCatalogProbe } from '../../acp/discovery/acp-model-catalog-probe'
import { acpModelCatalogInputStamp } from '../../acp/discovery/acp-model-catalog-input-stamp'
import { acpLaunchSpecFor } from '../../acp/launch/acp-launch-registry'
import { FakeAcpChild } from '../../acp/process/testing/acp-scripted-connection.test-fixture'
import { resolveProviderChildEnv } from '../../provider-process/provider-process-launch'
import type { AcpLaunchSpec } from '../../acp/launch/acp-launch-contract'
import type { OpenCodeAgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'

const accountHome: OpenCodeAgentSessionAccountHome = {
  kind: 'opencode',
  locator: { kind: 'unmanaged' }
}

it.each(['opencode', 'opencode2'])(
  'lists enabled %s providers and re-stamps the catalog when its config changes',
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
      const builtins = ['opencode/free', 'alibaba/old']
      let service = builtins
      const deps: Parameters<typeof createAcpModelCatalogProbe>[1] = {
        dataDirectory: join(root, 'data'),
        homePath: home,
        inheritedEnv: {},
        resolveEnvironment: async () => ({
          PATH: root,
          XDG_CONFIG_HOME: join(home, '.config'),
          OPENCODE_CONFIG: explicitConfig,
          OPENCODE_CONFIG_DIR: join(root, 'config-dir')
        }),
        resolveCommand: () => executable,
        probeVersion: async () => ({ version: '2.5.1' }),
        runListing: async (launch) => {
          const child = resolveProviderChildEnv(launch, {})
          return launch.args.join(' ') === 'models' &&
            launch.cwd === workspace &&
            child.XDG_CONFIG_HOME === join(home, '.config') &&
            child.OPENCODE_CONFIG_DIR === join(root, 'config-dir')
            ? service.join('\r\n')
            : ''
        },
        connectSession: (launch, options) => {
          const child = new FakeAcpChild(launch, options)
          const peer = child.agent
          const agentCapabilities = { sessionCapabilities: { delete: {} } }
          const availableModels = builtins.map((modelId) => ({ modelId, name: 'Built-in' }))
          const models = { currentModelId: 'opencode/free', availableModels }
          peer.on('initialize', (f) => peer.reply(f, { protocolVersion: 1, agentCapabilities }))
          peer.on('session/new', (f) => peer.reply(f, { sessionId: 'listing', models }))
          peer.on('session/delete', (f) => peer.reply(f, {}))
          return child
        }
      }
      const probe = createAcpModelCatalogProbe(spec, deps)
      const stamp = async () =>
        (await probe.resolve?.(accountHome, workspace, 'snapshot'))?.inputStamp

      const initial = await stamp()
      expect(await stamp()).toBe(initial)
      const legacy = await acpModelCatalogInputStamp(spec, {
        command: executable,
        prefixArgs: [],
        env: { ...(await deps.resolveEnvironment()), ...spec.env },
        homePath: home,
        workspace
      })
      expect.soft(initial).not.toBe(legacy)
      const scope = { workspacePath: workspace }
      const defaults = await probe(accountHome, scope)
      expect(defaults.models.map((m) => m.id)).toEqual(['opencode/free', 'alibaba/old'])
      const file = join(home, '.config', 'opencode', 'opencode.jsonc')
      await mkdir(join(file, '..'), { recursive: true })
      await writeFile(
        file,
        '{ // user config\n"provider":{"zdd":{"models":{"a":{}}}}, "disabled_providers":["alibaba",],}'
      )
      service = [...builtins, 'zdd/a', 'magpie/zdd/meta/muse:free']
      const listed = await probe(accountHome, scope)
      const result = await probe(accountHome, { ...scope, selectedModels: ['opencode/free'] })
      const expected = ['opencode/free', 'zdd/a', 'magpie/zdd/meta/muse:free']
      expect(listed.models.map((m) => m.id)).toEqual(expected)
      expect(result.models.map((m) => m.id)).toEqual(expected)
      expect(result.models[0].label).toBe('Built-in')
      expect(result.models[2].effortsKnown).toBe(false)
      await rm(file)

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
