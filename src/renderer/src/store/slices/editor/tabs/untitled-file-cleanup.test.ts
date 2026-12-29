import { afterEach, expect, it, vi } from 'vitest'
import {
  installRuntimeFileClientEnvironment,
  runtimeEnvironmentCall
} from '@/runtime/files/runtime-file-client-test-harness'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { beginPendingTab } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { workspaceIdentityOf } from '#shared/window-ownership/window-claims'
import { createEditorStore, createEditorTabsStore } from '../editor-slice-test-harness'
import { editorPlacementIntent } from './editor-placement-intent'
import { deleteUntouchedUntitledFile } from './untitled-file-cleanup'

installRuntimeFileClientEnvironment()
afterEach(() => {
  replaceRuntimeEnvironmentRevisions([])
  vi.unstubAllGlobals()
})

it.each(['unchanged', 'replaced'])(
  'cleans up only the machine owning the placeholder before the mutation import (%s)',
  async (pairing) => {
    const host = { id: 'server', createdAt: 1, pairingRevision: 7 }
    replaceRuntimeEnvironmentRevisions([host])
    const store = createEditorStore()
    const requests: [string, number | undefined][] = []
    runtimeEnvironmentCall.mockImplementation(({ method, expectedEnvironmentPairingRevision }) => {
      requests.push([method, expectedEnvironmentPairingRevision])
      return { ok: true, result: { size: 0 } }
    })

    deleteUntouchedUntitledFile(store.getState, {
      id: '/repo/untitled.md',
      filePath: '/repo/untitled.md',
      relativePath: 'untitled.md',
      worktreeId: 'wt-1',
      runtimeEnvironmentId: host.id,
      language: 'markdown',
      mode: 'edit',
      isDirty: false,
      isUntitled: true
    })
    if (pairing === 'replaced') {
      replaceRuntimeEnvironmentRevisions([{ ...host, pairingRevision: 8 }], {
        retired: [host.id],
        sameHost: []
      })
    }
    await vi.dynamicImportSettled()
    expect(requests).toEqual(
      pairing === 'unchanged'
        ? [
            ['files.stat', 7],
            ['files.delete', 7]
          ]
        : []
    )
  }
)

it('keeps an untouched note on disk when its open ends in the window already showing it', async () => {
  setWindowOwnershipSnapshot(
    {
      claims: [],
      ownerByWorkspace: {},
      splitByWorkspace: {
        [workspaceIdentityOf('local', 'wt-1')]: [{ windowKey: 'win-2', tabIds: ['their-tab'] }]
      }
    },
    { hydrated: true }
  )
  replaceRuntimeEnvironmentRevisions([{ id: 'server', createdAt: 1, pairingRevision: 7 }])
  const requests: string[] = []
  runtimeEnvironmentCall.mockImplementation(({ method }) => {
    requests.push(method)
    return { ok: true, result: { size: 0 } }
  })
  const store = createEditorTabsStore()
  const id = '/repo/untitled.md'
  store.setState({
    openFiles: [
      {
        id,
        filePath: id,
        relativePath: 'untitled.md',
        worktreeId: 'wt-1',
        runtimeEnvironmentId: 'server',
        language: 'markdown',
        mode: 'edit',
        isDirty: false,
        isUntitled: true
      }
    ]
  })
  const answer = beginPendingTab('proposed', 'wt-1', id, { kind: 'open' })
  const intent = editorPlacementIntent(store.getState, 'wt-1')
  intent.register(id)
  intent.finish(() => 'proposed')
  answer('their-tab')

  await vi.dynamicImportSettled()
  expect(store.getState().openFiles).toEqual([])
  expect(requests).toEqual([])
})
