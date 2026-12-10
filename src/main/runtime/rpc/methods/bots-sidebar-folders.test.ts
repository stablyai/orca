import { describe, expect, it } from 'vitest'
import { EMPTY_BOT_SIDEBAR_FOLDER_STATE } from '../../../../shared/bots/bot-sidebar-folders'
import { BotSidebarFolderCreateParams } from '../../../../shared/rpc-contract/bots-sidebar-folders-params'
import { BOT_SIDEBAR_FOLDER_METHODS } from './bots-sidebar-folders'
import type { RpcContext } from '../core'

function runtimeWith(uiState: Record<string, unknown>, writeThrows = false) {
  const state = uiState
  const runtime = {
    getUIState: () => state,
    updateUIState: (patch: Record<string, unknown>) => {
      if (writeThrows) {
        throw new Error('read-only')
      }
      Object.assign(state, patch)
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this fake implements exactly the runtime methods the handlers use.
  const contextRuntime = runtime as unknown as RpcContext['runtime']
  return { runtime: contextRuntime, state }
}

function call<Result>(
  runtime: RpcContext['runtime'],
  name: (typeof BOT_SIDEBAR_FOLDER_METHODS)[number]['name'],
  raw?: unknown
): Result {
  const method = BOT_SIDEBAR_FOLDER_METHODS.find((candidate) => candidate.name === name)
  if (!method) {
    throw new Error(`Missing method ${name}`)
  }
  const params = method.params ? method.params.parse(raw) : undefined
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the matched method's schema parsed the params.
  const parsed = params as never
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only reads runtime.
  const context = { runtime } as unknown as RpcContext
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: callers name the matched handler's result shape.
  return method.handler(parsed, context) as Result
}

describe('Bot sidebar folder RPC', () => {
  it('creates, renames, nests, places and deletes folders additively', () => {
    const { runtime, state } = runtimeWith({})
    const first = call<{ folder: { id: string; name: string } }>(runtime, 'bots.folders.create', {
      name: ' Work ',
      parentId: null
    })
    expect(first.folder.name).toBe('Work')
    const second = call<{ folder: { id: string; parentId: string } }>(
      runtime,
      'bots.folders.create',
      {
        name: 'Mobile',
        parentId: first.folder.id
      }
    )
    expect(second.folder.parentId).toBe(first.folder.id)

    call(runtime, 'bots.folders.rename', {
      folderId: second.folder.id,
      name: 'Phone'
    })
    expect(state.botSidebarFolders).toMatchObject({
      folders: expect.arrayContaining([
        expect.objectContaining({ id: second.folder.id, name: 'Phone' })
      ])
    })

    call(runtime, 'bots.folders.place', {
      entryKey: 'qa',
      folderId: second.folder.id
    })
    expect(state.botSidebarFolders).toMatchObject({
      placements: { 'local/qa': second.folder.id }
    })
    call(runtime, 'bots.folders.place', { entryKey: 'qa' })
    expect(state.botSidebarFolders).toMatchObject({ placements: {} })
    call(runtime, 'bots.folders.place', { entryKey: 'qa', folderId: null })
    expect(state.botSidebarFolders).toMatchObject({ placements: { 'local/qa': null } })

    call(runtime, 'bots.folders.delete', { folderId: second.folder.id })
    expect(state.botSidebarFolders).toMatchObject({
      folders: [expect.objectContaining({ id: first.folder.id })]
    })
  })

  it('rejects moving a folder inside its own subtree', () => {
    const { runtime } = runtimeWith({})
    const parent = call<{ folder: { id: string } }>(runtime, 'bots.folders.create', {
      name: 'Parent',
      parentId: null
    })
    const child = call<{ folder: { id: string } }>(runtime, 'bots.folders.create', {
      name: 'Child',
      parentId: parent.folder.id
    })
    expect(() =>
      call(runtime, 'bots.folders.move', {
        folderId: parent.folder.id,
        parentId: child.folder.id
      })
    ).toThrow('A folder cannot move inside itself')
  })

  it('accepts an 80-character name and rejects 81', () => {
    expect(
      BotSidebarFolderCreateParams.safeParse({ name: 'a'.repeat(80), parentId: null }).success
    ).toBe(true)
    expect(
      BotSidebarFolderCreateParams.safeParse({ name: 'a'.repeat(81), parentId: null }).success
    ).toBe(false)
  })

  it('drops legacy room parents from reads and keeps folders and placements', () => {
    const { runtime, state } = runtimeWith({
      botSidebarFolders: {
        folders: [{ id: 'work', name: 'Work', parentId: null }],
        placements: { 'local/g2': 'work' },
        groupParents: {
          'local/g2': 'local/g1',
          'local/g1': 'local/g2'
        }
      }
    })
    const listed = call<{ botSidebarFolders: Record<string, unknown> }>(
      runtime,
      'bots.folders.list'
    )
    expect(listed.botSidebarFolders).toMatchObject({
      folders: [{ id: 'work', name: 'Work', parentId: null }],
      placements: { 'local/g2': 'work' }
    })
    expect(listed.botSidebarFolders).not.toHaveProperty('groupParents')
    call(runtime, 'bots.folders.rename', { folderId: 'work', name: 'Deep work' })
    expect(state.botSidebarFolders).not.toHaveProperty('groupParents')
  })

  it('accepts the retired group move without changing the sidebar state', () => {
    const { runtime, state } = runtimeWith({
      botSidebarFolders: {
        folders: [{ id: 'work', name: 'Work', parentId: null }],
        placements: { 'local/g2': 'work' }
      }
    })
    const result = call<{ groupKey: string; parentKey: null }>(runtime, 'bots.groups.move', {
      groupKey: 'local/g2',
      parentKey: 'local/g1'
    })
    expect(result).toMatchObject({ groupKey: 'local/g2', parentKey: null })
    expect(state.botSidebarFolders).toEqual({
      folders: [{ id: 'work', name: 'Work', parentId: null }],
      placements: { 'local/g2': 'work' }
    })
  })

  it('returns empty state when the desktop UI store is unavailable and refuses unreadable writes', () => {
    // SAFETY: list only needs getUIState, which a missing method already guards against.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: list tolerates a runtime with no UI store.
    const unavailable = {} as RpcContext['runtime']
    expect(call(unavailable, 'bots.folders.list')).toEqual({
      botSidebarFolders: EMPTY_BOT_SIDEBAR_FOLDER_STATE
    })
    const { runtime } = runtimeWith({}, true)
    expect(() => call(runtime, 'bots.folders.create', { name: 'Work' })).toThrow(
      'Bot sidebar folder state is unavailable'
    )
  })
})
