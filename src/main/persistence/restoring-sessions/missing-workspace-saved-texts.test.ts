// A worktree scan that leaves a workspace out (its drive is away) proves no removal, so its unsaved texts stay saved.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  getDefaultPersistedState,
  getDefaultWorkspaceSession
} from '../../../shared/orca-profiles/constants'
import { hostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
import type { IpcHandleRegistrar } from '../../ipc/lazy-ipc-handle-group'
import { registerHostCatalogHandlers } from '../../ipc/worktrees/listing/register-host-catalog-handlers'
import { Store } from '../loading-store/store'
import { dropWorkspacesTheListingInvalidates } from './invalid-workspace-layout-purge'

const AWAY = 'repo::/srv/away'
let profileDir: string
let store: Store

function openStore(hostId: ExecutionHostId): void {
  const state = getDefaultPersistedState(profileDir)
  state.repos = [
    {
      id: 'repo',
      path: '/srv/repo',
      displayName: 'repo',
      badgeColor: '#000',
      addedAt: 1,
      executionHostId: hostId,
      ...(hostId === 'local' ? {} : { connectionId: 'box' })
    }
  ]
  const session = {
    ...getDefaultWorkspaceSession(),
    openFilesByWorktree: {
      [AWAY]: [
        {
          filePath: '/srv/away/a.txt',
          relativePath: 'a.txt',
          worktreeId: AWAY,
          language: 'plaintext',
          dirtyDraftContent: 'typed'
        }
      ]
    }
  }
  if (hostId === 'local') {
    state.workspaceSession = session
  } else {
    state.workspaceSessionsByHostId = { [hostId]: session }
  }
  const authority = { readSerializedState: () => undefined, writeSerializedState: () => {} }
  store = new Store({
    dataFile: join(profileDir, 'orca-state.json'),
    profileStateAuthority: authority,
    initialAuthorityState: { authority, takeParsedState: () => state },
    skipLayoutOwnerLoadRepairs: true
  })
  store.setWorktreeMeta(hostWorktreeTarget({ id: AWAY, hostId }), { displayName: 'away' })
}

const savedTexts = (hostId: ExecutionHostId) =>
  store
    .getWorkspaceSession(hostId)
    .openFilesByWorktree?.[AWAY]?.map(({ dirtyDraftContent }) => dirtyDraftContent)

beforeEach(() => {
  profileDir = mkdtempSync(join(tmpdir(), 'missing-texts-'))
  installFakeAppEnvironment({ getPath: () => profileDir })
})
afterEach(async () => {
  await store.freezeWritesAsync()
  rmSync(profileDir, { recursive: true, force: true })
})

it.each(['ssh:box', 'local'] as const)(
  'keeps the texts when a scan of %s leaves the workspace out',
  (hostId) => {
    openStore(hostId)
    expect(savedTexts(hostId)).toEqual(['typed'])
    dropWorkspacesTheListingInvalidates(store, {
      repoId: 'repo',
      repoKind: 'git',
      authoritative: true,
      source: 'git',
      catalogVersion: { epoch: '1', sequence: 1 },
      worktrees: []
    })
    expect(savedTexts(hostId)).toEqual(['typed'])
  }
)

it('keeps the texts when the window forgets a workspace that a scan left out', () => {
  openStore('ssh:box')
  const handlers = new Map<string, Parameters<IpcHandleRegistrar['handle']>[1]>()
  registerHostCatalogHandlers({ store }, { handle: (name, handler) => handlers.set(name, handler) })
  const result = Reflect.apply(
    handlers.get('worktrees:forgetRemovedForExecutionHost')!,
    undefined,
    [undefined, { repoId: 'repo', executionHostId: 'ssh:box', worktreeIds: [AWAY] }]
  )
  expect(result).toEqual({ forgottenWorktreeIds: [AWAY] })
  expect(savedTexts('ssh:box')).toEqual(['typed'])
})
