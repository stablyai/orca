import { expect, it, onTestFinished, vi } from 'vitest'
import type { Project, ProjectHostSetup } from '../../../shared/project/project-types'
import { resolveProjectCatalogEnvironment } from '../../runtime/project-context/project-catalog-environment'
import { createAgentModelCatalogService } from './agent-model-catalog-service'
import {
  AgentModelCatalogStore,
  type AgentModelCatalogProbe,
  type AgentModelCatalogSuccess
} from './agent-model-catalog-store'

const listing = (ids: readonly string[]): AgentModelCatalogSuccess => ({
  origin: 'probe',
  complete: true,
  models: ids.map((id, index) => ({ id, label: id, isDefault: index === 0, efforts: [] }))
})

const project = (id: string, repoId: string, envVars?: Record<string, string>): Project => ({
  id,
  displayName: id,
  badgeColor: '#000000',
  sourceRepoIds: [repoId],
  ...(envVars ? { config: { envVars } } : {}),
  createdAt: 1,
  updatedAt: 1
})

const setup = (
  id: string,
  projectId: string,
  repoId: string,
  hostId: ProjectHostSetup['hostId']
): ProjectHostSetup => ({
  id,
  projectId,
  repoId,
  hostId,
  displayName: repoId,
  path: '/work/shared',
  setupState: 'ready',
  setupMethod: 'legacy-repo',
  createdAt: 1,
  updatedAt: 1
})

it('lists a project with its own env and never reuses another project or host catalog', async () => {
  const vertex = project('proj-vertex', 'repo-vertex', {
    GOOGLE_CLOUD_PROJECT: 'vertex-project',
    GOOGLE_CLOUD_LOCATION: 'us-central1'
  })
  const plain = project('proj-plain', 'repo-plain')
  const setups = [
    setup('setup-vertex', vertex.id, 'repo-vertex', 'local'),
    setup('setup-plain', plain.id, 'repo-plain', 'ssh:other')
  ]
  const projectStore = {
    getRepo: () => undefined,
    getProjects: () => [vertex, plain],
    getProjectHostSetups: () => setups
  }
  const runs: { models: string[]; env: Readonly<Record<string, string>> | undefined }[] = []
  const probe: AgentModelCatalogProbe = Object.assign(async () => listing(['openai/plain']), {
    resolve: vi.fn(async (_home, _cwd, _lookup, _operation, _launchDirectory, context) => {
      const isVertex = context?.projectEnv?.GOOGLE_CLOUD_PROJECT === 'vertex-project'
      const models = isVertex ? ['google-vertex/gemini-3-pro'] : ['openai/plain']
      return {
        identity: { command: 'omp' },
        inputStamp: JSON.stringify(context?.projectEnv ?? {}),
        run: async () => {
          runs.push({ models, env: context?.projectEnv })
          return listing(models)
        }
      }
    })
  })
  const service = createAgentModelCatalogService({
    store: new AgentModelCatalogStore({ now: () => 1_000 }),
    getConversation: () => undefined,
    getRecord: () => undefined,
    drivesRecord: () => true,
    resolveAccountHome: async () => ({ variable: 'PI_CODING_AGENT_DIR', path: '/home/omp' }),
    resolveProjectEnvironment: (scope) => resolveProjectCatalogEnvironment(projectStore, scope),
    listsInChatFolder: new Set(['omp']),
    probes: { omp: probe }
  })
  onTestFinished(() => service.stop())

  const read = (workspaceId: string, executionHostId: string) =>
    service.read({
      agent: 'omp',
      workspacePath: '/work/shared',
      workspaceId,
      executionHostId,
      waitForListing: true
    })
  const first = await read('repo-vertex::/work/shared', 'local')
  expect(first.origin === 'unknown' ? [] : first.models.map((model) => model.id)).toEqual([
    'google-vertex/gemini-3-pro'
  ])
  const second = await read('repo-plain::/work/shared', 'ssh:other')
  expect(second.origin === 'unknown' ? [] : second.models.map((model) => model.id)).toEqual([
    'openai/plain'
  ])
  expect(runs).toEqual([
    {
      models: ['google-vertex/gemini-3-pro'],
      env: {
        GOOGLE_CLOUD_PROJECT: 'vertex-project',
        GOOGLE_CLOUD_LOCATION: 'us-central1'
      }
    },
    { models: ['openai/plain'], env: undefined }
  ])
})
