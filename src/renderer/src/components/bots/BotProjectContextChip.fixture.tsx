import { defineFixture } from '../../component-fixtures/component-fixture'
import { fixtureCos } from '../../component-fixtures/fixture-bot-panel'
import type { AppState } from '@/store/types'
import { projectHostSetupProjectionFromRepos } from '#shared/project/host-setup/project-host-setup-projection'
import type { Repo } from '#shared/repository/repo-types'
import { BotProjectContextChip } from './BotProjectContextChip'

function checkout(id: string, path: string, connectionId?: string): Repo {
  return {
    id,
    path,
    displayName: 'acme-api',
    badgeColor: '#10b981',
    kind: 'git',
    addedAt: 1,
    ...(connectionId ? { connectionId } : {}),
    gitRemoteIdentity: {
      canonicalKey: 'github.com/acme/acme-api',
      remoteName: 'origin',
      remoteUrl: 'https://github.com/acme/acme-api.git'
    }
  }
}

function chipFixture(repos: Repo[]): ReturnType<typeof defineFixture> {
  const { projects, setups } = projectHostSetupProjectionFromRepos(repos)
  const store: Partial<AppState> = {
    repos,
    projects,
    projectHostSetups: setups,
    sshTargetLabels: new Map([['build-server', 'Build server']])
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
