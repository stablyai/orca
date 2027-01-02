import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IpcMainInvokeEvent } from 'electron'
import { expect, it, vi } from 'vitest'
import { getAppEnvironment, setAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { THREAD_HOME_REQUEST } from '#shared/folder-workspaces/thread-home'
import { registerProjectGroupHandlers } from '../../ipc/repos/project-group-handlers'
import { Store } from '../../persistence/loading-store/store'
import { initDataPath } from '../../persistence/loading-store/user-data-path'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../orca-runtime'
import { RpcDispatcher } from '../rpc/dispatcher'
import { PROJECT_GROUP_METHODS } from '../rpc/methods/projects/project-group-rpc-methods'
import { FOLDER_WORKSPACE_METHODS } from '../rpc/methods/workspaces/folder-workspace'

it.each(['folderWorkspace.delete', 'projectGroup.delete', 'desktop projectGroups:delete'] as const)(
  '%s during a create keeps it joinable, then refuses to replay the deleted workspace',
  async (deletion) => {
    const path = await mkdtemp(join(tmpdir(), 'orca-folder-receipt-'))
    try {
      const store = createSqliteTestStore(Store, { dataFile: join(path, 'profile', 'data.json') })
      const runtime = new OrcaRuntimeService(store)
      const dispatcher = new RpcDispatcher({
        runtime,
        methods: [...FOLDER_WORKSPACE_METHODS, ...PROJECT_GROUP_METHODS]
      })
      const call = (method: string, params: unknown) =>
        dispatcher.dispatch({ id: method, authToken: 'test-token', method, params })
      let finishSetup = (): void => {}
      const setup = new Promise<void>((resolve) => {
        finishSetup = resolve
      })
      vi.spyOn(runtime.parts.workspaceCreation, 'finishGroupFolderCreation').mockImplementation(
        async (_input, _group, folderWorkspace) => {
          await setup
          return { folderWorkspace }
        }
      )
      const dedupe = vi.spyOn(runtime.parts.workspaceCreation, 'dedupeFolderWorkspaceCreate')
      const group = (name: string) =>
        store.createProjectGroup({ name, parentPath: path, createdFrom: 'manual' }).id
      const [doomed, kept] = [group('doomed'), group('kept')]
      const create = (projectGroupId: string, replayOnly = false) =>
        call('folderWorkspace.create', {
          projectGroupId,
          name: 'docs',
          clientMutationId: `create-${projectGroupId}`,
          ...(replayOnly ? { clientMutationReplayOnly: true } : {})
        })
      const rowsIn = (groupId: string) =>
        store.getFolderWorkspaces().filter((row) => row.projectGroupId === groupId)

      const pending = [create(doomed), create(kept)]
      await vi.waitFor(() => expect(store.getFolderWorkspaces()).toHaveLength(2))
      const [deletedId, keptId] = [rowsIn(doomed)[0].id, rowsIn(kept)[0].id]

      if (deletion === 'desktop projectGroups:delete') {
        const ipc = new Map<string, (event: IpcMainInvokeEvent, args: unknown) => unknown>()
        registerProjectGroupHandlers(null, store, runtime, {
          handle: (channel, handler) => ipc.set(channel, handler)
        })
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler ignores its Electron event.
        const event = {} as IpcMainInvokeEvent
        expect(await ipc.get('projectGroups:delete')?.(event, { groupId: doomed })).toBe(true)
      } else {
        const params =
          deletion === 'projectGroup.delete'
            ? { groupId: doomed }
            : { folderWorkspaceId: deletedId }
        expect(await call(deletion, params)).toMatchObject({ ok: true, result: { deleted: true } })
      }
      expect(rowsIn(doomed)).toEqual([])

      // Still running: a retry joins it instead of creating a second workspace.
      const joined = create(doomed)
      await vi.waitFor(() => expect(dedupe).toHaveBeenCalledTimes(3))
      finishSetup()
      for (const response of await Promise.all([pending[0], joined])) {
        expect(response).toMatchObject({ result: { folderWorkspace: { id: deletedId } } })
      }
      await pending[1]
      expect(rowsIn(doomed)).toEqual([])

      expect(await create(doomed, true)).toMatchObject({
        ok: false,
        error: { code: 'retry_not_replayable' }
      })
      expect(await create(kept, true)).toMatchObject({
        ok: true,
        result: { folderWorkspace: { id: keptId } }
      })
    } finally {
      await closeTestStores()
      await rm(path, { recursive: true, force: true })
    }
  }
)

it('creates threads without a project over RPC and refuses to replay one deleted mid-create', async () => {
  const path = await mkdtemp(join(tmpdir(), 'orca-thread-receipt-'))
  const previousEnv = getAppEnvironment()
  try {
    // Thread folders live under the profile's data folder.
    setAppEnvironment({ ...previousEnv, getPath: () => path })
    initDataPath()
    const store = createSqliteTestStore(Store, { dataFile: join(path, 'profile', 'data.json') })
    const runtime = new OrcaRuntimeService(store)
    const dispatcher = new RpcDispatcher({ runtime, methods: FOLDER_WORKSPACE_METHODS })
    const call = (method: string, params: unknown) =>
      dispatcher.dispatch(
        { id: method, authToken: 'test-token', method, params },
        { clientKind: 'mobile', pairedDeviceId: 'phone-1' }
      )
    const create = (extra: Record<string, unknown> = {}) =>
      call('folderWorkspace.create', {
        projectGroupId: THREAD_HOME_REQUEST,
        agentLaunchMode: 'structured',
        ...extra
      })
    let finishSetup = (): void => {}
    const setup = new Promise<void>((resolve) => {
      finishSetup = resolve
    })
    const finish = vi
      .spyOn(runtime.parts.workspaceCreation, 'finishGroupFolderCreation')
      .mockImplementation(async (_input, _group, folderWorkspace) => ({ folderWorkspace }))

    expect(await create()).toMatchObject({ ok: true })
    expect(store.getFolderWorkspaces()).toHaveLength(1)
    expect(await create({ name: 'named' })).toMatchObject({
      ok: false,
      error: { message: 'invalid_thread_home_request' }
    })

    finish.mockImplementation(async (_input, _group, folderWorkspace) => {
      await setup
      return { folderWorkspace }
    })
    const [{ id: keptId }] = store.getFolderWorkspaces()
    const pending = create({ clientMutationId: 'thread-1' })
    await vi.waitFor(() => expect(store.getFolderWorkspaces()).toHaveLength(2))
    const deletedId = store.getFolderWorkspaces().find((row) => row.id !== keptId)?.id
    expect(await call('folderWorkspace.delete', { folderWorkspaceId: deletedId })).toMatchObject({
      ok: true,
      result: { deleted: true }
    })
    finishSetup()
    expect(await pending).toMatchObject({ result: { folderWorkspace: { id: deletedId } } })

    expect(
      await create({ clientMutationId: 'thread-1', clientMutationReplayOnly: true })
    ).toMatchObject({ ok: false, error: { code: 'retry_not_replayable' } })
    expect(store.getFolderWorkspaces().map((row) => row.id)).toEqual([keptId])
  } finally {
    await closeTestStores()
    setAppEnvironment(previousEnv)
    initDataPath()
    await rm(path, { recursive: true, force: true })
  }
})
