import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { useAppStore } from '@/store'
import { uncheckedRuntimeHostStatusSnapshot } from '#shared/remote-runtime/host-status/runtime-host-status'
import { removeProjectSecret } from './remove-project-secret'

const deleted: string[] = []
const initialState = useAppStore.getInitialState()

beforeEach(() => {
  deleted.length = 0
  clearRuntimeCompatibilityCache()
  const gpuBox = uncheckedRuntimeHostStatusSnapshot(
    { environmentId: 'gpu-box', pairingRevision: 1 },
    1
  )
  useAppStore.setState({
    runtimeStatusByEnvironmentId: new Map([
      [
        'gpu-box',
        {
          status: null,
          checkedAt: 1,
          snapshot: {
            ...gpuBox,
            checkedAt: 1,
            verification: 'unavailable',
            transport: 'disconnected'
          }
        }
      ]
    ])
  })
  vi.stubGlobal('window', {
    api: {
      projects: {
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
          deleted.push(selector)
          return selector === 'staging'
            ? { id: 'x', ok: false, error: { code: 'runtime_error', message: 'Disk full.' } }
            : { id: 'x', ok: true, result: { deleted: true } }
        }
      }
    }
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  useAppStore.setState(initialState, true)
})

async function remove(answer: boolean) {
  const updateProject = vi.fn(async () => true)
  const removed = await removeProjectSecret({
    t: translate,
    confirm: async () => {
      expect([deleted, updateProject.mock.calls]).toEqual([[], []])
      return answer
    },
    project: {
      id: 'p',
      displayName: 'Storefront',
      badgeColor: '#000000',
      sourceRepoIds: [],
      createdAt: 1,
      updatedAt: 1
    },
    name: 'API_KEY',
    computers: [
      { id: 'local', label: 'This device', isRemote: false },
      { id: 'runtime:build-box', label: 'Build box', isRemote: true },
      { id: 'runtime:staging', label: 'Staging', isRemote: true },
      { id: 'runtime:gpu-box', label: 'GPU box', isRemote: true }
    ],
    pickedId: 'runtime:build-box',
    updateProject
  })
  return { removed, updates: updateProject.mock.calls.length }
}

// A deleted value can't be brought back.
it('deletes nothing before the answer or on Cancel', async () => {
  expect(await remove(false)).toEqual({ removed: false, updates: 0 })
  expect(deleted).toEqual([])
})

// A key believed deleted stays usable on the computer that kept it.
it('leaves the computer it called offline alone and names each one that kept the value', async () => {
  const warned = vi.spyOn(toast, 'warning').mockReturnValue('')
  expect(await remove(true)).toEqual({ removed: true, updates: 1 })
  expect(deleted.sort()).toEqual(['build-box', 'local', 'staging'])
  expect(warned.mock.lastCall).toEqual([
    'Removed API_KEY, but could not clear stored values on: Staging, GPU box'
  ])
})
