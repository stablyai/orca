import { expect, it } from 'vitest'
import type { StructuredAgentModelCatalogContext } from '../installation/structured-agent-runtime-registration-types'
import { structuredAgentRuntimeMetadata } from '../installation/structured-agent-runtime-metadata'
import { registeredModelCatalogDiscovery } from './structured-agent-model-catalog-wiring'

const context = {
  deps: {
    stateDirectory: '/tmp/orca-catalog-wiring-test',
    resolveWorkspacePath: async (workspaceId: string) => workspaceId,
    resolveLaunchArgs: async () => [],
    resolveClaudeAuthPolicy: () => ({ account: 'system' })
  },
  environment: {
    resolveBaseEnvironment: async () => ({}),
    resolveAgentEnvironment: async () => ({}),
    refreshAfterMissingProgram: async () => {},
    bindCatalogSources: () => () => {}
  }
} satisfies StructuredAgentModelCatalogContext

it('registers content-stamped workspace sharing for opencode 1.x and opencode2', () => {
  const registrations = ['opencode', 'opencode2'].map((agent) => {
    const metadata = structuredAgentRuntimeMetadata(agent)
    if (!metadata) {
      throw new Error(`missing ${agent} registration`)
    }
    return { definition: metadata.definition, modelCatalog: metadata.modelCatalog }
  })
  const discovery = registeredModelCatalogDiscovery(registrations, context)

  expect([...discovery.contentStampedInChatFolder].sort()).toEqual(['opencode', 'opencode2'])
  expect(discovery.listsInChatFolder.has('opencode')).toBe(true)
  expect(discovery.listsInChatFolder.has('opencode2')).toBe(true)
  expect(Object.keys(discovery.probes).sort()).toEqual(['opencode', 'opencode2'])
})
