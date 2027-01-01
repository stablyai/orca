import { installSharedBotHostCatalog } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import type { Bot } from '#shared/bot-types'
import type { Project, ProjectHostSetup } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import type { SharedBotHostsState } from '#shared/bots/shared-with-me/shared-bot-hosts'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { SettingsInsetGroup } from './BotSettingsRows'
import { BotProjectBindingGroup } from './BotProjectBindingGroup'

const windowsHost = 'runtime:binding-fixture-windows'
const sharedHost = 'runtime:binding-fixture-shared'
const sharedEnvironment = 'binding-fixture-shared'

const localProject: Project = {
  id: 'shared-project',
  displayName: 'Local checkout',
  badgeColor: '#737373',
  sourceRepoIds: ['repo-local'],
  config: { secretDeclarations: [{ name: 'LOCAL_SECRET' }] },
  createdAt: 1,
  updatedAt: 1
}

const localRepo: Repo = {
  id: 'repo-local',
  path: '/Users/me/orca',
  displayName: 'Local checkout',
  badgeColor: '#737373',
  addedAt: 1
}

const windowsRepo: Repo = {
  id: 'repo-windows',
  path: 'C:\\orca',
  displayName: 'Windows checkout',
  badgeColor: '#2563eb',
  addedAt: 1,
  executionHostId: windowsHost
}

const sharedRepo: Repo = {
  id: 'repo-shared',
  path: 'C:\\shared',
  displayName: 'Shared checkout',
  badgeColor: '#16a34a',
  addedAt: 1,
  executionHostId: sharedHost
}

const projectHostSetups: ProjectHostSetup[] = [
  {
    id: 'setup-local',
    projectId: localProject.id,
    hostId: 'local',
    repoId: localRepo.id,
    path: localRepo.path,
    displayName: localRepo.displayName,
    setupState: 'ready',
    setupMethod: 'legacy-repo',
    createdAt: 1,
    updatedAt: 1
  },
  {
    id: 'setup-shared',
    projectId: localProject.id,
    hostId: sharedHost,
    repoId: sharedRepo.id,
    path: sharedRepo.path,
    displayName: sharedRepo.displayName,
    setupState: 'ready',
    setupMethod: 'legacy-repo',
    createdAt: 1,
    updatedAt: 1
  },
  {
    id: 'setup-windows',
    projectId: localProject.id,
    hostId: windowsHost,
    repoId: windowsRepo.id,
    path: windowsRepo.path,
    displayName: windowsRepo.displayName,
    setupState: 'ready',
    setupMethod: 'legacy-repo',
    createdAt: 1,
    updatedAt: 1
  }
]

const store = {
  settings: { ...getDefaultSettings('/home/fixture'), uiLanguage: 'en' as const },
  projects: [localProject],
  projectHostSetups,
  repos: [localRepo, sharedRepo, windowsRepo]
}

function windowsBot(overrides: Partial<Parameters<typeof makeTestBot>[0]> = {}): Bot {
  return stampBotHost(windowsHost, makeTestBot({ id: 'bot-windows', ...overrides }))
}

function sharedBot(overrides: Partial<Parameters<typeof makeTestBot>[0]> = {}): Bot {
  return stampBotHost(sharedHost, makeTestBot({ id: 'bot-shared', ...overrides }))
}

function stubSharedHostCatalog(): void {
  const state: SharedBotHostsState = {
    sharing: true,
    hosts: [
      {
        environmentId: sharedEnvironment,
        shareId: 'share-1',
        botId: 'bot-shared',
        botName: 'Shared bot',
        ownerName: 'Owner',
        link: 'live',
        holds: false,
        held: []
      }
    ],
    requests: []
  }
  Reflect.set(window.api, 'sharedBotHosts', {
    list: async () => state,
    onChanged: (listener: (next: SharedBotHostsState) => void) => {
      listener(state)
      return () => {}
    }
  })
  installSharedBotHostCatalog()
  Reflect.set(window.api, 'runtimeEnvironments', {
    ...window.api.runtimeEnvironments,
    call: async () => ({
      ok: false,
      error: { code: 'forbidden', message: 'Shared host project list is not shared' }
    })
  })
}

function stubOwnedHostCatalog(answer: 'missing' | 'unreachable' | 'pending'): void {
  Reflect.set(window.api, 'runtimeEnvironments', {
    ...window.api.runtimeEnvironments,
    call: async (args: { selector: string; method: string }) => {
      if (args.method === 'status.get') {
        return createCompatibleRuntimeStatusResponse(args.selector)
      }
      if (args.method === 'project.list') {
        if (answer === 'pending') {
          return new Promise(() => {})
        }
        if (answer === 'unreachable') {
          return {
            ok: false,
            error: { code: 'remote_runtime_unavailable', message: 'Offline' }
          }
        }
        return { ok: true, result: { projects: [] } }
      }
      return { ok: false, error: { code: 'runtime_error', message: args.method } }
    }
  })
}

function view(bot: Bot): React.JSX.Element {
  return (
    <div className="w-[380px] bg-sidebar p-4">
      <SettingsInsetGroup>
        <BotProjectBindingGroup bot={bot} update={async () => null} />
      </SettingsInsetGroup>
    </div>
  )
}

export const sharedBound = defineFixture({
  width: 480,
  store,
  setup: stubSharedHostCatalog,
  render: () => view(sharedBot({ projectId: localProject.id }))
})

export const sharedCustomId = defineFixture({
  width: 480,
  store,
  setup: stubSharedHostCatalog,
  render: () => view(sharedBot({ projectId: 'custom-shared-project' }))
})

export const sharedUnbound = defineFixture({
  width: 480,
  store,
  setup: stubSharedHostCatalog,
  render: () => view(sharedBot())
})

export const ownedMissing = defineFixture({
  width: 480,
  store,
  setup: () => stubOwnedHostCatalog('missing'),
  render: () => view(windowsBot({ projectId: 'missing-project' }))
})

export const ownedUnavailable = defineFixture({
  width: 480,
  store,
  setup: () => stubOwnedHostCatalog('unreachable'),
  render: () => view(windowsBot({ projectId: localProject.id }))
})

export const ownedLoading = defineFixture({
  width: 480,
  store,
  setup: () => stubOwnedHostCatalog('pending'),
  render: () => view(windowsBot({ projectId: localProject.id }))
})
