import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  noteWslHostWorktreeListing,
  setWslHostWorktreeListingListener
} from '../../host-repo-catalog-snapshot/wsl-host-worktree-listing-observer'
import { wslMoveCutoverFixture } from '../../persistence/__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../../persistence/__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import { ORCAD_MIGRATION_STAYED_TABS_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/orcad-runtime-capabilities'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { wslMoveMainPorts } from './wsl-move-main-ports'
import { registerWslMoveStayingHandOver } from './wsl-move-staying-hand-over-wiring'

const mocks = vi.hoisted(() => ({ userDataPath: '', isConnected: false, call: vi.fn() }))
vi.mock('electron', () => ({
  app: { getPath: () => mocks.userDataPath },
  ipcMain: { handle: () => {}, removeHandler: () => {} }
}))
vi.mock('../../wsl/host-lifecycle/wsl-host-service-instance', () => ({
  getWslHostService: () => ({ isConnected: async () => mocks.isConnected })
}))
vi.mock('../../runtime/environments/requests/runtime-environment-transport-routing', () => ({
  callRuntimeEnvironment: mocks.call
}))

beforeEach(() => {
  mocks.userDataPath = mkdtempSync(join(tmpdir(), 'wsl-move-staying-wiring-'))
  mocks.call.mockReset().mockResolvedValue({ ok: false, error: { message: 'no' } })
  seedWslMoveCutover(
    mocks.userDataPath,
    wslMoveCutoverFixture(
      'move-1',
      'retained',
      { unmovedWorktreePaths: ['Z:\\trees\\wt'] },
      { repoIds: ['app'] }
    )
  )
})

afterEach(() => {
  vi.useRealTimers()
  setWslHostWorktreeListingListener(null)
  rmSync(mocks.userDataPath, { recursive: true, force: true })
})

it.each([true, false])(
  'asks again only a host that is still connected, without starting it (connected: %s)',
  async (isConnected) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    mocks.isConnected = isConnected
    registerWslMoveStayingHandOver(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a missing folder hands nothing over.
      {} as Store,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the overlay is waited for.
      {
        parts: {
          layout: {
            remoteServerLayouts: {
              partitions: { overlay: { ready: async () => {}, isMoveHandedOver: () => true } }
            }
          }
        }
      } as unknown as OrcaRuntimeService,
      wslMoveMainPorts()
    )
    const worktrees = [{ id: 'app::/mnt/z/trees/wt', path: '/mnt/z/trees/wt', prunable: true }]
    noteWslHostWorktreeListing(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the kind is read.
      { id: 'wsl:Ubuntu', orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' } as never },
      'worktree.detectedList',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the result is read.
      {
        ok: true,
        result: { repoId: 'app', authoritative: true, source: 'git', worktrees }
      } as unknown as RuntimeRpcResponse<unknown>
    )
    await vi.advanceTimersByTimeAsync(60_000)
    expect(
      mocks.call.mock.calls.map(([, environmentId, method, , , , , options]) => [
        environmentId,
        method,
        options
      ])
    ).toEqual(
      isConnected
        ? [
            [
              'wsl:Ubuntu',
              'worktree.detectedList',
              { background: true, preparation: { wslStart: 'never', background: true } }
            ]
          ]
        : []
    )
  }
)

it('asks the host to keep a name someone chose there since it listed the workspace', async () => {
  registerWslMoveStayingHandOver(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the name and the texts are read.
    {
      getSettings: () => ({}),
      getWorkspaceSession: () => ({}),
      getWorktreeMetaForHost: () => ({ displayName: 'My name', displayNameIsPinned: true })
    } as unknown as Store,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the overlay is used.
    {
      parts: {
        layout: {
          remoteServerLayouts: {
            partitions: {
              overlay: {
                ready: async () => {},
                isMoveHandedOver: () => false,
                stageMovedDrafts: () => {}
              }
            }
          }
        }
      }
    } as unknown as OrcaRuntimeService,
    wslMoveMainPorts()
  )
  const id = 'app::/mnt/z/trees/wt'
  noteWslHostWorktreeListing(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the kind is read.
    { id: 'wsl:Ubuntu', orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' } as never },
    'worktree.detectedList',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the result is read.
    {
      ok: true,
      result: {
        repoId: 'app',
        authoritative: true,
        source: 'git',
        worktrees: [{ id, path: '/mnt/z/trees/wt', branch: 'feat', displayNameMode: 'automatic' }]
      }
    } as unknown as RuntimeRpcResponse<unknown>
  )
  await vi.waitFor(() => expect(mocks.call).toHaveBeenCalled())
  expect(mocks.call.mock.calls[0].slice(2, 4)).toEqual([
    'worktree.set',
    { worktree: `id:${id}`, displayName: 'My name', onlyIfNameAutomatic: true }
  ])
})

it.each([
  { capabilities: undefined, methods: ['status.get'] },
  {
    capabilities: [ORCAD_MIGRATION_STAYED_TABS_RUNTIME_CAPABILITY],
    methods: ['status.get', 'orcad.migration.importStayedTabs']
  }
])('sends tabs only to a host that says it takes them ($methods)', async (host) => {
  mocks.call.mockResolvedValue({ ok: true, result: { capabilities: host.capabilities } })
  const localId = 'app::Z:\\trees\\wt'
  const file = { filePath: 'Z:\\trees\\wt\\a.txt', relativePath: 'a.txt', worktreeId: localId }
  registerWslMoveStayingHandOver(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these are read.
    {
      getSettings: () => ({}),
      getWorktreeMetaForHost: () => undefined,
      getWorkspaceSession: () => ({
        ...getDefaultWorkspaceSession(),
        openFilesByWorktree: { [localId]: [{ ...file, language: 'plaintext' }] }
      })
    } as unknown as Store,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the overlay is used.
    {
      parts: {
        layout: {
          remoteServerLayouts: {
            partitions: {
              overlay: {
                ready: async () => {},
                isMoveHandedOver: () => false,
                stageMovedDrafts: () => {}
              }
            }
          }
        }
      }
    } as unknown as OrcaRuntimeService,
    wslMoveMainPorts()
  )
  noteWslHostWorktreeListing(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the kind is read.
    { id: 'wsl:Ubuntu', orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' } as never },
    'worktree.detectedList',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the result is read.
    {
      ok: true,
      result: {
        repoId: 'app',
        authoritative: true,
        source: 'git',
        worktrees: [{ id: 'app::/mnt/z/trees/wt', path: '/mnt/z/trees/wt' }]
      }
    } as unknown as RuntimeRpcResponse<unknown>
  )
  await vi.waitFor(() =>
    expect(mocks.call.mock.calls.map(([, , method]) => method)).toEqual(host.methods)
  )
  await new Promise(setImmediate)
  expect(mocks.call).toHaveBeenCalledTimes(host.methods.length)
})
