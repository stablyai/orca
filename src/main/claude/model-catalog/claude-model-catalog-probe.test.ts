import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { agentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { createAgentModelCatalogFilePersistence } from '../../native-chat/agent-model-catalog/agent-model-catalog-persistence'
import { AgentModelCatalogStore } from '../../native-chat/agent-model-catalog/agent-model-catalog-store'
import type { runAgentModelCatalogListing } from '../../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import {
  createClaudeModelCatalogProbe,
  runClaudeListing,
  type ClaudeModelCatalogProbeDeps
} from './claude-model-catalog-probe'

it('re-stamps the Claude catalog when the gateway model cache changes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-claude-catalog-stamp-'))
  try {
    const executable = join(root, process.platform === 'win32' ? 'claude.cmd' : 'claude')
    await writeFile(executable, '', { mode: 0o755 })
    const accountDir = join(root, 'account')
    const gatewayModels = join(accountDir, 'cache', 'gateway-models.json')
    await mkdir(join(accountDir, 'cache'), { recursive: true })
    await writeFile(join(accountDir, 'settings.json'), '{}')
    const probe = createClaudeModelCatalogProbe({
      resolveInheritedEnv: async () => ({ PATH: root }),
      resolveCommand: () => ({ command: executable, prefixArgs: [] }),
      resolveAuthPolicy: () => ({ account: 'system' })
    })
    const stamp = async () =>
      (
        await probe.resolveLegacy?.(
          agentSessionAccountHome({ accountHomeVariable: 'CLAUDE_CONFIG_DIR' }, accountDir),
          undefined,
          'snapshot'
        )
      )?.inputStamp

    const missing = await stamp()
    const listing = '{"baseUrl":"http://gw","fetchedAt":1,"models":[{"id":"claude-a"}]}'
    await writeFile(gatewayModels, listing)
    const cached = await stamp()
    expect(cached).not.toBe(missing)
    await writeFile(gatewayModels, listing)
    expect(await stamp()).toBe(cached)
    await writeFile(
      gatewayModels,
      '{"baseUrl":"http://gw","fetchedAt":2,"models":[{"id":"claude-a"},{"id":"claude-b"}]}'
    )
    expect(await stamp()).not.toBe(cached)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('rediscovers after editing the Claude --settings file in place and when it is missing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-claude-external-settings-'))
  let persistence: ReturnType<typeof createAgentModelCatalogFilePersistence> | undefined
  try {
    const executable = join(root, process.platform === 'win32' ? 'claude.cmd' : 'claude')
    await writeFile(executable, '', { mode: 0o755 })
    const launchDirectory = join(root, 'workspace')
    await mkdir(launchDirectory)
    const settingsArgument = '{extra settings.json'
    const settings = join(launchDirectory, settingsArgument)
    await writeFile(settings, '{"model":"first"}')
    const probe = createClaudeModelCatalogProbe({
      resolveInheritedEnv: async () => ({ PATH: root }),
      resolveCommand: () => ({ command: executable, prefixArgs: [] }),
      resolveLaunchArgs: () => [`--settings=${settingsArgument}`],
      resolveAuthPolicy: () => ({ account: 'system' })
    })
    const home = agentSessionAccountHome({ accountHomeVariable: 'CLAUDE_CONFIG_DIR' }, root)
    let probeCount = 0
    const restart = async () => {
      await persistence?.close()
      persistence = createAgentModelCatalogFilePersistence(root)
      const store = new AgentModelCatalogStore()
      await store.attachPersistence(persistence)
      const resolved = await probe.resolve!(home, root, 'snapshot', undefined, launchDirectory)
      store.observeInputs('catalog', resolved.inputStamp)
      if (store.probeDue('catalog')) {
        await store.refresh('catalog', 'claude', async () => {
          probeCount += 1
          return {
            models: [{ id: 'fixture', label: 'Fixture', isDefault: true, efforts: [] }],
            complete: true,
            origin: 'probe'
          }
        })
      }
      await store.flushPersistence()
      return { stamp: resolved.inputStamp, identity: resolved.identity }
    }

    const saved = await restart()
    expect(await restart()).toEqual(saved)
    const beforeEdit = probeCount

    await writeFile(settings, '{"model":"second model"}')
    const edited = await restart()
    expect(edited.identity).toEqual(saved.identity)
    expect(probeCount - beforeEdit, 'same-path edit must launch a discovery probe').toBe(1)
    expect(edited.stamp).toBeUndefined()
    expect(await restart()).toEqual(edited)

    await rm(settings)
    expect((await restart()).stamp).toBeUndefined()
    expect((await restart()).stamp).toBeUndefined()
    expect(probeCount).toBe(6)
  } finally {
    await persistence?.close()
    await rm(root, { recursive: true, force: true })
  }
})

it('drops an inherited OAuth token when listing a saved account, keeping it for System default', async () => {
  const envs: NodeJS.ProcessEnv[] = []
  const runListing: typeof runAgentModelCatalogListing = async (_launch, options) => {
    envs.push({ ...options.inheritedEnv })
    return ''
  }
  const makeDeps = (account: 'managed' | 'system'): ClaudeModelCatalogProbeDeps => ({
    resolveInheritedEnv: async () => ({
      PATH: '/usr/bin',
      CLAUDE_CODE_OAUTH_TOKEN: 'account-a-token',
      ANTHROPIC_AUTH_TOKEN: 'gateway-token',
      CLAUDE_CODE_USE_BEDROCK: '1'
    }),
    resolveCommand: () => ({ command: 'claude', prefixArgs: [] }),
    resolveAuthPolicy: () => ({ account }),
    runListing
  })

  await runClaudeListing(makeDeps('managed'), {
    accountHomePath: '/accounts/b',
    stdin: '{}',
    site: 'claude-probe-test'
  })
  expect(envs.at(-1)).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN')
  expect(envs.at(-1)?.ANTHROPIC_AUTH_TOKEN).toBe('gateway-token')

  await runClaudeListing(makeDeps('system'), {
    accountHomePath: '/accounts/b',
    stdin: '{}',
    site: 'claude-probe-test'
  })
  expect(envs.at(-1)?.CLAUDE_CODE_OAUTH_TOKEN).toBe('account-a-token')
})
