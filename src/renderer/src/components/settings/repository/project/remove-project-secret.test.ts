// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { isValidElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Project, ProjectHostSetup } from '#shared/project/project-types'
import { uncheckedRuntimeHostStatusSnapshot } from '#shared/remote-runtime/host-status/runtime-host-status'
import type { OrcaHooks } from '#shared/workspace-setup/orca-yaml-hook-types'
import { i18n, loadRendererUiLanguage, translate } from '@/i18n/i18n'
import { getTranslatedExecutionHostLabel } from '@/runtime/hosts/display/execution-host-label'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { useAppStore } from '@/store'
import { removeProjectSecret } from './remove-project-secret'
import { useProjectSecretsState } from './use-project-secrets-state'

const deleted: string[] = []
const saved: string[] = []
const savedConfigs: unknown[] = []
const initialState = useAppStore.getInitialState()
const project: Project = {
  id: 'p',
  displayName: 'Storefront',
  badgeColor: '#000000',
  sourceRepoIds: [],
  createdAt: 1,
  updatedAt: 1,
  config: { secretDeclarations: [{ name: 'API_KEY', required: true }] }
}
const computers: ExecutionHostId[] = [
  'local',
  'runtime:build-box',
  'runtime:staging',
  'runtime:gpu-box'
]
const servers = [
  ['build-box', 'Build box'],
  ['staging', 'Staging'],
  ['gpu-box', 'GPU box']
].map(([id, name]) => ({
  id,
  name,
  createdAt: 1,
  updatedAt: 1,
  lastUsedAt: null,
  runtimeId: null,
  endpoints: [],
  preferredEndpointId: '',
  pairingRevision: 1
}))
const noYaml: OrcaHooks = { scripts: {} }

function setup(hostId: ExecutionHostId): ProjectHostSetup {
  return {
    id: hostId,
    projectId: 'p',
    hostId,
    repoId: '',
    path: '/srv/storefront',
    displayName: 'Storefront',
    setupState: 'ready',
    setupMethod: 'legacy-repo',
    createdAt: 1,
    updatedAt: 1
  }
}

function setOffline(environmentId: string, offline: boolean): void {
  const unchecked = uncheckedRuntimeHostStatusSnapshot({ environmentId, pairingRevision: 1 }, 1)
  const snapshot = {
    ...unchecked,
    checkedAt: 1,
    verification: 'unavailable' as const,
    transport: offline ? ('disconnected' as const) : ('ready' as const)
  }
  useAppStore.setState({
    runtimeStatusByEnvironmentId: new Map([
      [environmentId, { status: null, checkedAt: 1, snapshot }]
    ])
  })
}

beforeEach(() => {
  deleted.length = 0
  saved.length = 0
  savedConfigs.length = 0
  clearRuntimeCompatibilityCache()
  useAppStore.setState({
    projects: [project],
    projectHostSetups: computers.map(setup),
    runtimeEnvironments: servers
  })
  setOffline('gpu-box', true)
  vi.spyOn(toast, 'success').mockReturnValue('')
  vi.stubGlobal('api', {
    projects: {
      listSecretBindings: async () => [],
      update: async ({ updates }: { updates: { config: unknown } }) => {
        savedConfigs.push(updates.config)
        saved.push('local')
        return project
      },
      deleteSecretBinding: async () => {
        deleted.push('local')
        return true
      }
    },
    runtimeEnvironments: {
      call: async ({ selector, method }: { selector: string; method: string }) => {
        if (method === 'status.get') {
          return createCompatibleRuntimeStatusResponse()
        }
        if (method === 'project.listSecretBindings') {
          return { id: 'x', ok: true, result: { bindings: [] } }
        }
        if (method === 'projectHostSetup.create') {
          return { id: 'x', ok: true, result: { result: { project, setup: setup('local') } } }
        }
        if (method === 'project.update') {
          saved.push(selector)
          return { id: 'x', ok: true, result: { project } }
        }
        deleted.push(selector)
        return selector === 'staging'
          ? { id: 'x', ok: false, error: { code: 'runtime_error', message: 'Disk full.' } }
          : { id: 'x', ok: true, result: { deleted: true } }
      }
    }
  })
})
afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  useAppStore.setState(initialState, true)
  await i18n.changeLanguage('en')
})

async function remove(
  answer: (description: unknown, setYaml: (yaml: OrcaHooks) => void) => boolean | Promise<boolean>
): Promise<void> {
  const { result, rerender } = renderHook(
    ({ yaml }) => {
      const shown = useAppStore((state) => state.projects[0])
      return useProjectSecretsState(shown, yaml, 'runtime:build-box')
    },
    { initialProps: { yaml: noYaml } }
  )
  await act(async () => {})
  await removeProjectSecret({
    t: translate,
    confirm: async ({ description }) => {
      expect([deleted, saved]).toEqual([[], []])
      let answered = false
      await act(async () => {
        answered = await answer(description, (yaml) => rerender({ yaml }))
      })
      return answered
    },
    name: 'API_KEY',
    state: result.current,
    updateProject: (id, updates) =>
      useAppStore.getState().updateProject(id, updates, 'runtime:build-box')
  })
}

// A deleted value can't be brought back.
it('deletes nothing before the answer or on Cancel', async () => {
  await remove(() => false)
  expect([deleted, saved]).toEqual([[], []])
})

// A key believed deleted stays usable on the computer that kept it.
it('deletes nothing on the computer it called offline and names each one that kept the value', async () => {
  const warned = vi.spyOn(toast, 'warning').mockReturnValue('')
  await remove(() => true)
  expect(saved).toEqual(expect.arrayContaining(['build-box', 'local', 'staging']))
  expect(deleted.sort()).toEqual(['build-box', 'local', 'staging'])
  expect(warned).toHaveBeenLastCalledWith(
    'Removed API_KEY, but could not clear stored values on: Staging, GPU box'
  )
})

type Change = (setYaml: (yaml: OrcaHooks) => void) => void | Promise<void>
// The answer would delete a value on a computer, or of a secret, the question was not about.
it.each<[string, Change]>([
  [
    'the project gains a computer',
    async () => {
      const added = await useAppStore.getState().createProjectHostSetup({
        projectId: 'p',
        hostId: 'runtime:new-box',
        path: '/srv/storefront'
      })
      expect(added?.setup.hostId).toBe('runtime:new-box')
    }
  ],
  ['an offline computer returns', () => setOffline('gpu-box', false)],
  [
    'orca.yaml turns out to declare the secret',
    (setYaml) => setYaml({ scripts: {}, secrets: [{ name: 'API_KEY', required: true }] })
  ],
  [
    'a computer is paired anew under the same id',
    () =>
      useAppStore.setState({
        runtimeEnvironments: servers.map((server) =>
          server.id === 'staging' ? { ...server, pairingRevision: 2 } : server
        )
      })
  ],
  [
    'the secret is removed and added again',
    () =>
      useAppStore.setState({
        projects: [{ ...project, config: { secretDeclarations: [{ name: 'API_KEY' }] } }]
      })
  ]
])('deletes nothing when %s while the question is open', async (_change, change) => {
  const failed = vi.spyOn(toast, 'error').mockReturnValue('')
  await remove(async (_description, setYaml) => {
    await change(setYaml)
    return true
  })
  expect({ deleted, saved }).toEqual({ deleted: [], saved: [] })
  expect(failed.mock.calls).toEqual([['Could not remove secret API_KEY. Try again.']])
})

// An active server is stamped about once a minute, so a real answer would keep failing.
it('accepts the answer after a last-use stamp, an equal re-read of the YAML and another edit', async () => {
  await remove((_description, setYaml) => {
    setYaml({ scripts: {} })
    const secretDeclarations = [{ name: 'API_KEY', required: true }, { name: 'ADDED' }]
    useAppStore.setState({
      runtimeEnvironments: servers.map((server) => ({ ...server, lastUsedAt: 2, updatedAt: 2 })),
      projects: [{ ...project, updatedAt: 2, config: { secretDeclarations } }]
    })
    return true
  })
  expect(deleted.sort()).toEqual(['build-box', 'local', 'staging'])
  expect(savedConfigs).toContainEqual({ secretDeclarations: [{ name: 'ADDED' }] })
})

const localName = getTranslatedExecutionHostLabel('local')
it.each([
  ['Cedar', 'Cedar', [`Cedar (${localName})`, 'Cedar (Build box)']],
  ['Cedar', 'this computer', ['Cedar', 'this computer']],
  [undefined, localName, [localName, `${localName} (Build box)`]],
  ['Build box', undefined, [`Build box (${localName})`, 'Build box']]
])('tells this computer named %s from a server named %s', async (here, there, expected) => {
  useAppStore.setState((state) => ({
    projectHostSetups: computers.slice(0, 2).map(setup),
    settings: {
      ...state.settings!,
      hostSettingOverrides: {
        local: { displayLabel: here },
        'runtime:build-box': { displayLabel: there }
      }
    }
  }))
  let text = ''
  await remove((description) => {
    text = isValidElement(description) ? renderToStaticMarkup(description) : ''
    return false
  })
  expect([...text.matchAll(/title="([^"]+)"/g)].map((match) => match[1])).toEqual(expected)
})

// A computer missing from the question is still deleted from.
it.each(['en', 'de', 'es', 'fr', 'ja', 'ko', 'pt', 'ru', 'tr', 'zh', 'zh-Hant'] as const)(
  'names all three computers in %s',
  async (language) => {
    await i18n.changeLanguage(await loadRendererUiLanguage(language))
    useAppStore.setState({ projectHostSetups: computers.slice(0, 3).map(setup) })
    const here = getTranslatedExecutionHostLabel('local')
    let text = ''
    await remove((description) => {
      text = isValidElement(description) ? renderToStaticMarkup(description) : ''
      return false
    })
    const shown = text.replaceAll(/<[^>]+>/g, '')
    expect([here, 'Build box', 'Staging'].filter((name) => !shown.includes(name))).toEqual([])
  }
)
