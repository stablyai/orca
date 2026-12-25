import { defineFixture } from '../../component-fixtures/component-fixture'
import { fixtureCos } from '../../component-fixtures/fixture-bot-panel'
import type { AppState } from '@/store/types'
import { projectHostSetupProjectionFromRepos } from '#shared/project/host-setup/project-host-setup-projection'
import type { Repo } from '#shared/repository/repo-types'
import { BotProjectContextChip } from './BotProjectContextChip'

function checkout(
  id: string,
  path: string,
  connectionId?: string,
  executionHostId?: Repo['executionHostId']
): Repo {
  return {
    id,
    path,
    displayName: 'acme-api',
    badgeColor: '#10b981',
    kind: 'git',
    addedAt: 1,
    ...(connectionId ? { connectionId } : {}),
    ...(executionHostId ? { executionHostId } : {}),
    gitRemoteIdentity: {
      canonicalKey: 'github.com/acme/acme-api',
      remoteName: 'origin',
      remoteUrl: 'https://github.com/acme/acme-api.git'
    }
  }
}

const servers = [
  ['studio', 'Studio server'],
  ['office', 'Office server']
] as const

const nestedSsh: Partial<AppState> = {
  runtimeEnvironments: servers.map(([id, name]) => ({
    id,
    name,
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    runtimeId: null,
    preferredEndpointId: id,
    endpoints: []
  })),
  sshStateByEnvironment: new Map(
    servers.map(([id]) => [
      id,
      {
        connectionStates: new Map(),
        targetLabels: new Map([['build-server', 'Build server']]),
        targetGenerations: new Map(),
        removedTargetLabels: new Map(),
        targetsHydrated: true
      }
    ])
  )
}

function chipFixture(repos: Repo[]): ReturnType<typeof defineFixture> {
  const { projects, setups } = projectHostSetupProjectionFromRepos(repos)
  const store: Partial<AppState> = {
    repos,
    projects,
    projectHostSetups: setups,
    sshTargetLabels: new Map([['build-server', 'Build server']]),
    ...nestedSsh
  }
  return defineFixture({
    width: 320,
    store,
    render: () => <BotProjectContextChip bot={{ ...fixtureCos, projectId: projects[0]!.id }} />,
    interact: (frame) => frame.querySelector('button')?.click()
  })
}

const local = checkout('api-local', '/Users/dev/acme-api')

export const twoMachines = chipFixture([
  local,
  checkout('api-remote', '/home/dev/acme-api', 'build-server')
])

export const twoCheckoutsOneMachine = chipFixture([
  local,
  checkout('api-second', '/Users/dev/acme-api-review')
])

export const oneMachine = chipFixture([local])

/** A paired server and the SSH host behind it can share one repo id. */
export const serverAndItsSshHost = chipFixture([
  checkout('api', '/srv/acme-api', undefined, 'runtime:studio'),
  checkout('api', '/home/dev/acme-api', 'build-server', 'runtime:studio')
])

export const sameNamedSshHosts = chipFixture([
  checkout('api-studio', '/home/dev/acme-api', 'build-server', 'runtime:studio'),
  checkout('api-office', '/home/dev/acme-api', 'build-server', 'runtime:office')
])
