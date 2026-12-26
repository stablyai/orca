import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import type { RuntimeClientEvent } from '#shared/remote-runtime/session-graph/runtime-client-events'
import { hostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type { IpcHandleListener, IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import { createSenderScopedRequestCancellations } from '../../renderer-requests/sender-scoped-request-cancellation'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../../persistence/persistence-test-harness'
import { quietRuntimeNotifier } from '../../../runtime/client/events/runtime-notifier.test-fixture'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { createWorktreeRemovalRegistry } from '../../../workspaces/removal/execution/worktree-removal-coordinator'
import { registerWorktreeMetadataHandlers } from './register-worktree-metadata-handlers'

const repo = makeRepo({ id: 'repo-1', path: '/work/repo-1' })
const worktreeId = 'repo-1::/work/repo-1'

let cleanup: (() => void)[] = []

beforeEach(async () => {
  testState.dir = await mkdtemp(join(tmpdir(), 'orca-worktree-meta-ipc-'))
})

afterEach(async () => {
  for (const clean of cleanup.toReversed()) {
    clean()
  }
  cleanup = []
  await closeTestStores()
  await removeTree(testState.dir)
})

function setup() {
  const store = createStore()
  store.addRepo(repo)
  const runtime = new OrcaRuntimeService(store)
  const desktopNotifications: string[] = []
  runtime.parts.window.setNotifier(
    quietRuntimeNotifier({
      worktreesChanged: (repoId) => {
        desktopNotifications.push(repoId)
      }
    })
  )
  cleanup.push(() => runtime.parts.window.setNotifier(null))

  const clientEvents: RuntimeClientEvent[] = []
  cleanup.push(
    runtime.parts.events.clientEvents.on((event) => {
      clientEvents.push(event)
    })
  )

  const handlers = new Map<string, IpcHandleListener>()
  const ipc: IpcHandleRegistrar = {
    handle: (channel, listener) => {
      handlers.set(channel, listener)
    }
  }
  registerWorktreeMetadataHandlers(
    {
      mainWindow: null,
      store,
      runtime,
      detectedWorktreeCancellations: createSenderScopedRequestCancellations(),
      worktreeRemovalsInFlight: createWorktreeRemovalRegistry()
    },
    ipc
  )

  const updateMetaHandler = handlers.get('worktrees:updateMeta')
  if (!updateMetaHandler) {
    throw new Error('worktrees:updateMeta handler was not registered')
  }
  const updateMeta = (args: {
    worktreeId: string
    executionHostId?: string
    updates: Partial<WorktreeMeta>
  }): unknown => Reflect.apply(updateMetaHandler, undefined, [undefined, args])

  return { store, clientEvents, desktopNotifications, updateMeta }
}

it('notifies remote clients on desktop pin changes without notifying desktop windows', () => {
  const { store, clientEvents, desktopNotifications, updateMeta } = setup()

  updateMeta({ worktreeId, executionHostId: 'local', updates: { isPinned: true } })
  expect(store.peekWorktreeMetaForHost(worktreeId, 'local')?.isPinned).toBe(true)
  expect(clientEvents).toEqual([{ type: 'worktreesChanged', repoId: 'repo-1' }])
  expect(desktopNotifications).toEqual([])

  // Repeating the same pin state or toggling unread must stay event-free.
  updateMeta({ worktreeId, executionHostId: 'local', updates: { isPinned: true } })
  updateMeta({ worktreeId, executionHostId: 'local', updates: { isUnread: true } })
  expect(clientEvents).toEqual([{ type: 'worktreesChanged', repoId: 'repo-1' }])

  updateMeta({ worktreeId, executionHostId: 'local', updates: { isPinned: false } })
  expect(store.peekWorktreeMetaForHost(worktreeId, 'local')?.isPinned).toBe(false)
  expect(clientEvents).toEqual([
    { type: 'worktreesChanged', repoId: 'repo-1' },
    { type: 'worktreesChanged', repoId: 'repo-1' }
  ])
  expect(desktopNotifications).toEqual([])
})

it('checks pin transitions against the target host copy for shared repo ids', () => {
  const { store, clientEvents, updateMeta } = setup()
  store.addRepo({ ...repo, connectionId: 'box' })
  const localTarget = hostWorktreeTarget({ id: worktreeId, hostId: 'local' })
  store.setWorktreeMeta(localTarget, { isPinned: true })

  updateMeta({ worktreeId, executionHostId: 'ssh:box', updates: { isPinned: true } })
  expect(store.peekWorktreeMetaForHost(worktreeId, 'ssh:box')?.isPinned).toBe(true)
  expect(clientEvents).toEqual([{ type: 'worktreesChanged', repoId: 'repo-1' }])
})

it('saves only http(s) workspace links and clears with an empty string', () => {
  const { store, updateMeta } = setup()
  const save = (workspaceUrl: string): unknown =>
    updateMeta({ worktreeId, executionHostId: 'local', updates: { workspaceUrl } })
  const saved = (): string | undefined =>
    store.peekWorktreeMetaForHost(worktreeId, 'local')?.workspaceUrl

  save('https://app.test/admin')
  expect(() => save('file:///etc/passwd')).toThrow('Invalid workspace URL.')
  expect(() => save('javascript:alert(1)')).toThrow('Invalid workspace URL.')
  expect(saved()).toBe('https://app.test/admin')

  save('')
  expect(saved()).toBe('')
})
