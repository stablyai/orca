import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { agentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { createAgentModelCatalogFilePersistence } from '../../native-chat/agent-model-catalog/agent-model-catalog-persistence'
import { AgentModelCatalogStore } from '../../native-chat/agent-model-catalog/agent-model-catalog-store'
import { createClaudeModelCatalogProbe } from './claude-model-catalog-probe'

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

it.each([
  ['stops before the sign-in reply', 2, {}],
  ['never says who is signed in', 3, { account: undefined }],
  ['never says which settings apply', 3, { effective: undefined }]
])('keeps the saved Claude list when a check %s', async (_how, replies, missing) => {
  const root = await mkdtemp(join(tmpdir(), 'orca-claude-half-finished-'))
  try {
    const facts = { account: { tokenSource: 'none' }, effective: {}, ...missing }
    const answers = [
      ['orca-model-discovery', { models: [{ value: 'opus' }] }],
      ['orca-model-settings', { applied: {}, effective: facts.effective }],
      ['orca-signin-discovery', { account: facts.account }]
    ].slice(0, replies)
    const probe = createClaudeModelCatalogProbe({
      resolveInheritedEnv: async () => ({ PATH: root, HOME: root, USERPROFILE: root }),
      resolveCommand: () => ({ command: join(root, 'claude'), prefixArgs: [] }),
      resolveAuthPolicy: () => ({ account: 'system' }),
      runListing: async (_launch, options) => {
        const lines = answers.map(([request_id, response]) =>
          JSON.stringify({
            type: 'control_response',
            response: { subtype: 'success', request_id, response }
          })
        )
        lines.forEach((line) => options.onOutput?.(`${line}\n`))
        if (replies < 3) {
          throw new Error('claude exited')
        }
        return lines.join('\n')
      }
    })
    const home = agentSessionAccountHome({ accountHomeVariable: 'CLAUDE_CONFIG_DIR' }, root)
    const store = new AgentModelCatalogStore()
    store.recordSuccess(
      'catalog',
      'claude',
      {
        models: ['opus', 'gateway'].map((id) => ({ id, label: id, isDefault: false, efforts: [] })),
        complete: true,
        origin: 'probe'
      },
      'discovery'
    )
    const seen: (string[] | undefined)[] = []
    await store.refresh('catalog', 'claude', (_models, operation, publish) =>
      probe(home, {
        operation,
        publish: Object.assign((...args: Parameters<NonNullable<typeof publish>>) => {
          publish?.(...args)
          seen.push(store.get('catalog')?.models.map(({ id }) => id))
        }, {})
      })
    )
    seen.push(store.get('catalog')?.models.map(({ id }) => id))
    expect(seen.length).toBeGreaterThan(replies - 1)
    expect(new Set(seen.map(String))).toEqual(new Set(['opus,gateway']))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
