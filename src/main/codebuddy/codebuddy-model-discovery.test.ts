import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { createAcpModelCatalogProbe } from '../acp/discovery/acp-model-catalog-probe'
import { createAgentModelCatalogService } from '../native-chat/agent-model-catalog/agent-model-catalog-service'
import { AgentModelCatalogStore } from '../native-chat/agent-model-catalog/agent-model-catalog-store'
import { CODEBUDDY_LAUNCH_SPEC } from './codebuddy-acp-launch-spec'

it('retires CodeBuddy aliases when a newer CLI fails to list or the version becomes unknown', async () => {
  const root = tmpdir()
  let version: string | null = null
  const probe = createAcpModelCatalogProbe(CODEBUDDY_LAUNCH_SPEC, {
    homePath: root,
    dataDirectory: root,
    resolveCommand: () => process.execPath,
    resolveEnvironment: async () => ({ CODEBUDDY_MODEL: 'selected' }),
    probeVersion: async () => ({ version }),
    connectSession: () => {
      throw new Error('catalog unavailable')
    }
  })
  const service = createAgentModelCatalogService({
    store: new AgentModelCatalogStore(),
    getConversation: () => undefined,
    getRecord: () => undefined,
    drivesRecord: () => true,
    resolveAccountHome: async () => ({
      variable: 'CODEBUDDY_CONFIG_DIR',
      path: join(root, 'codebuddy-test')
    }),
    probes: { codebuddy: probe },
    listsInChatFolder: new Set(['codebuddy'])
  })
  onTestFinished(() => service.stop())
  const models = async (v: string | null) => {
    version = v
    const answer = await service.read({
      agent: 'codebuddy',
      workspacePath: root,
      waitForListing: true,
      relist: true
    })
    return answer.origin === 'unknown' ? [] : answer.models.map((m) => m.id)
  }
  const aliases = ['default-model', 'fast-model', 'balanced-model', 'primary-model', 'deep-model']
  expect(await models('2.120.9')).toEqual([])
  expect(await models('2.121.0')).toEqual(aliases)
  expect(await models('2.125.4')).toEqual(aliases)
  expect(await models('2.125.5')).toEqual([])
  expect(await models('2.191.3')).toEqual([])
  expect(await models('2.125.5-rc.1')).toEqual([])
  expect(await models('2.124.0-beta.1')).toEqual([])
  expect(await models('2.123.1')).toEqual(aliases)
  expect(await models(null)).toEqual([])
  expect(await models('unknown')).toEqual([])
})
