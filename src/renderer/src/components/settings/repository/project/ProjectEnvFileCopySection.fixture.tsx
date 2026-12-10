import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { Project } from '../../../../../../shared/project/project-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { ProjectEnvFileCopySection } from './ProjectEnvFileCopySection'

const repo: Repo = {
  id: 'repo-1',
  path: '/Users/dev/orca',
  displayName: 'orca',
  badgeColor: '#3b82f6',
  addedAt: 0
}

const project: Project = {
  id: 'project-1',
  displayName: 'orca',
  badgeColor: '#3b82f6',
  sourceRepoIds: ['repo-1'],
  createdAt: 0,
  updatedAt: 0,
  config: { copyEnvFiles: true }
}

function stubListedFiles(relPaths: string[]): void {
  Reflect.set(window.api, 'fs', { listFiles: async () => relPaths })
}

/** Noise paths stay in the listing on purpose: the section filter must drop them in the render. */
const nestedPaths = [
  '.env',
  '.env.local',
  'apps/web/.env.local',
  'packages/cli/.env.test',
  'packages/cli/src/.env',
  'node_modules/pkg/.env',
  'src/env-loader.ts'
]

const section = (
  <ProjectEnvFileCopySection repo={repo} project={project} updateProject={() => {}} forceVisible />
)

export const tree = defineFixture({
  width: 720,
  setup: () => {
    stubListedFiles(nestedPaths)
  },
  render: () => section
})

export const rootOnly = defineFixture({
  width: 720,
  setup: () => {
    stubListedFiles(['.env', '.env.production'])
  },
  render: () => section
})

export const empty = defineFixture({
  width: 720,
  setup: () => {
    stubListedFiles([])
  },
  render: () => section
})
