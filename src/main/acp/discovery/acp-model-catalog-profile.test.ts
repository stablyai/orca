import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { createAcpModelCatalogProbe } from './acp-model-catalog-probe'

const tempRoots: string[] = []

afterEach(async () => {
  for (const root of tempRoots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

it('lists an OMP profile through the profile env override', async () => {
  const dataDirectory = await mkdtemp(join(tmpdir(), 'orca-omp-profile-catalog-'))
  tempRoots.push(dataDirectory)
  let listedProfile: string | undefined
  const connection = {
    initialize: async () => ({
      protocolVersion: 1,
      agentCapabilities: { sessionCapabilities: { delete: {} } }
    }),
    start: async () => ({
      kind: 'new' as const,
      sessionId: 'omp-profile-listing',
      response: {
        sessionId: 'omp-profile-listing',
        models: {
          currentModelId: 'profile/model',
          availableModels: [{ modelId: 'profile/model', name: 'Profile Model' }]
        },
        configOptions: []
      }
    }),
    setConfigOption: async () => ({ configOptions: [] }),
    deleteSession: async () => ({}),
    close: async () => false,
    onExit: () => {}
  }
  const spec = acpLaunchSpecFor('omp')
  if (!spec) {
    throw new Error('OMP launch spec missing')
  }
  const probe = createAcpModelCatalogProbe(spec, {
    dataDirectory,
    homePath: dataDirectory,
    resolveEnvironment: async () => ({ PATH: '/usr/bin' }),
    resolveCommand: () => '/usr/bin/omp',
    probeVersion: async () => ({ version: '17.0.5' }),
    connectSession: (launch) => {
      listedProfile = launch.env?.OMP_PROFILE
      return connection
    }
  })
  const result = await probe(
    { variable: 'PI_CODING_AGENT_DIR', path: join(dataDirectory, 'agent') },
    { workspacePath: '/work/repo', profile: 'work' }
  )
  expect(listedProfile).toBe('work')
  expect(result.models.map((model) => model.id)).toContain('profile/model')
})
