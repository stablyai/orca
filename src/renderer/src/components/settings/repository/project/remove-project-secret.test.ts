import { isValidElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Project, ProjectHostSetup } from '#shared/project/project-types'
import { uncheckedRuntimeHostStatusSnapshot } from '#shared/remote-runtime/host-status/runtime-host-status'
import { i18n, loadRendererUiLanguage, translate } from '@/i18n/i18n'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { useAppStore } from '@/store'
import { removeProjectSecret } from './remove-project-secret'

const deleted: string[] = []
const saved: string[] = []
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
const computers: { id: ExecutionHostId; label: string; isRemote: boolean }[] = [
  { id: 'local', label: 'This device', isRemote: false },
  { id: 'runtime:build-box', label: 'Build box', isRemote: true },
  { id: 'runtime:staging', label: 'Staging', isRemote: true },
  { id: 'runtime:gpu-box', label: 'GPU box', isRemote: true }
]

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
  clearRuntimeCompatibilityCache()
  useAppStore.setState({
    projects: [project],
    projectHostSetups: computers.map((c) => setup(c.id))
  })
  setOffline('gpu-box', true)
  vi.spyOn(toast, 'success').mockReturnValue('')
  vi.stubGlobal('window', {
    api: {
      projects: {
        update: async () => {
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
    }
  })
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  useAppStore.setState(initialState, true)
  await i18n.changeLanguage('en')
})

function remove(
  answer: (description: unknown) => boolean | Promise<boolean>,
  named = computers
): Promise<boolean> {
  return removeProjectSecret({
    t: translate,
    confirm: async ({ description }) => {
      expect([deleted, saved]).toEqual([[], []])
      return answer(description)
    },
    project,
    name: 'API_KEY',
    computers: named,
    pickedId: 'runtime:build-box',
    hostId: 'runtime:build-box',
    isCurrent: () => true
  })
}

// A deleted value can't be brought back.
it('deletes nothing before the answer or on Cancel', async () => {
  expect(await remove(() => false)).toBe(false)
  expect([deleted, saved]).toEqual([[], []])
})

// A key believed deleted stays usable on the computer that kept it.
it('leaves the computer it called offline alone and names each one that kept the value', async () => {
  const warned = vi.spyOn(toast, 'warning').mockReturnValue('')
  expect(await remove(() => true)).toBe(true)
  expect(saved.sort()).toEqual(['build-box', 'local', 'staging'])
  expect(deleted.sort()).toEqual(['build-box', 'local', 'staging'])
  expect(warned.mock.calls).toEqual([
    ['Removed API_KEY, but could not clear stored values on: Staging, GPU box']
  ])
})

// A computer the question never named would lose the secret from its list but keep the value.
it.each([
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
  ['an offline computer returns', async () => setOffline('gpu-box', false)]
])('deletes nothing when %s while the question is open', async (_change, change) => {
  const failed = vi.spyOn(toast, 'error').mockReturnValue('')
  const removed = await remove(async () => {
    await change()
    return true
  })
  expect({ removed, deleted, saved }).toEqual({ removed: false, deleted: [], saved: [] })
  expect(failed.mock.calls).toEqual([['Could not remove secret API_KEY. Try again.']])
})

// A computer missing from the question is still deleted from.
it.each(['en', 'de', 'es', 'fr', 'ja', 'ko', 'pt', 'ru', 'tr', 'zh', 'zh-Hant'] as const)(
  'names all three computers in %s',
  async (language) => {
    await i18n.changeLanguage(await loadRendererUiLanguage(language))
    const here = translate('settings.project.secrets.removeHere', 'this computer')
    let text = ''
    await remove(
      (description) => {
        text = isValidElement(description) ? renderToStaticMarkup(description) : ''
        return false
      },
      computers.slice(0, 3)
    )
    const shown = text.replaceAll(/<[^>]+>/g, '')
    expect([here, 'Build box', 'Staging'].filter((name) => !shown.includes(name))).toEqual([])
  }
)
