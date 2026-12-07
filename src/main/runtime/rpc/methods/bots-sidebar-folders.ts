import { randomUUID } from 'node:crypto'
import {
  EMPTY_BOT_SIDEBAR_FOLDER_STATE,
  addBotSidebarFolder,
  canMoveBotSidebarFolder,
  indexBotSidebarFolders,
  moveBotSidebarFolder,
  normalizeBotSidebarFolderState,
  removeBotSidebarFolder,
  renameBotSidebarFolder,
  withBotSidebarFolderPlacement,
  type BotSidebarFolderState
} from '../../../../shared/bots/bot-sidebar-folders'
import {
  getBotSidebarGroupPath,
  moveBotSidebarGroup,
  removeBotSidebarGroup
} from '../../../../shared/bots/bot-sidebar-group-parents'
import { normalizeBotSidebarView } from '../../../../shared/bots/bot-sidebar-view'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  BotSidebarFolderCreateParams,
  BotSidebarFolderDeleteParams,
  BotSidebarFolderMoveParams,
  BotSidebarFolderPlaceParams,
  BotSidebarFolderRenameParams,
  BotSidebarGroupMoveParams
} from '../../../../shared/rpc-contract/bots-sidebar-folders-params'
import { runtimeBotGroups } from '../../../bots/bot-group-runtime'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../core'

export function readRuntimeBotSidebar(runtime: RpcContext['runtime']) {
  let botSidebarView
  try {
    botSidebarView = normalizeBotSidebarView(runtime.getUIState().botSidebarView)
  } catch {
    botSidebarView = normalizeBotSidebarView(undefined)
  }
  return { botSidebarView, botSidebarFolders: readRuntimeBotSidebarFolders(runtime) }
}

/** Safely reads folder organization from a runtime whose desktop UI store may be unavailable. */
function readRuntimeBotSidebarFolders(runtime: RpcContext['runtime']): BotSidebarFolderState {
  try {
    const getUIState = runtime.getUIState
    if (typeof getUIState !== 'function') {
      return EMPTY_BOT_SIDEBAR_FOLDER_STATE
    }
    return normalizeBotSidebarFolderState(getUIState.call(runtime).botSidebarFolders)
  } catch {
    return EMPTY_BOT_SIDEBAR_FOLDER_STATE
  }
}

function saveRuntimeBotSidebarFolders(
  runtime: RpcContext['runtime'],
  value: unknown
): BotSidebarFolderState {
  const state = normalizeBotSidebarFolderState(value)
  try {
    runtime.updateUIState({ botSidebarFolders: state })
  } catch {
    throw new InvalidArgumentError('Bot sidebar folder state is unavailable')
  }
  return state
}

function resolveEntryKey(rawKey: string): string {
  const key = rawKey.trim()
  return key.includes('/') ? key : `${LOCAL_EXECUTION_HOST_ID}/${key}`
}

function requireFolder(state: BotSidebarFolderState, folderId: string): void {
  if (!indexBotSidebarFolders(state.folders).has(folderId)) {
    throw new InvalidArgumentError('Folder not found')
  }
}

function nextFolderId(state: BotSidebarFolderState): string {
  let id = `folder-${randomUUID()}`
  while (indexBotSidebarFolders(state.folders).has(id)) {
    id = `folder-${randomUUID()}`
  }
  return id
}

function localGroupId(groupKey: string): string | null {
  const prefix = `${LOCAL_EXECUTION_HOST_ID}/`
  return groupKey.startsWith(prefix) ? groupKey.slice(prefix.length) : null
}

function requireLocalGroup(runtime: RpcContext['runtime'], groupKey: string): void {
  const groupId = localGroupId(groupKey)
  if (!groupId) {
    throw new InvalidArgumentError('Group not found')
  }
  const groups = runtime.bots.enabled() ? runtimeBotGroups(runtime).store.listing() : []
  if (!groups.some((group) => group.id === groupId)) {
    throw new InvalidArgumentError('Group not found')
  }
}

export const BOT_SIDEBAR_FOLDER_METHODS = [
  defineMethod({
    name: 'bots.folders.list',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: (_params, { runtime }) => ({
      botSidebarFolders: readRuntimeBotSidebarFolders(runtime)
    })
  }),
  defineMethod({
    name: 'bots.folders.create',
    permission: 'workspace',
    share: 'not-shared',
    params: BotSidebarFolderCreateParams,
    handler: (params, { runtime }) => {
      const current = readRuntimeBotSidebarFolders(runtime)
      const parentId = params.parentId ?? null
      if (parentId !== null) {
        requireFolder(current, parentId)
      }
      const folder = { id: nextFolderId(current), name: params.name, parentId }
      const state = saveRuntimeBotSidebarFolders(runtime, {
        ...current,
        folders: addBotSidebarFolder(current.folders, folder)
      })
      const added = state.folders.find((candidate) => candidate.id === folder.id)
      if (!added) {
        throw new InvalidArgumentError('Folder could not be created')
      }
      return {
        folder: added,
        botSidebarFolders: state
      }
    }
  }),
  defineMethod({
    name: 'bots.folders.rename',
    permission: 'workspace',
    share: 'not-shared',
    params: BotSidebarFolderRenameParams,
    handler: (params, { runtime }) => {
      const current = readRuntimeBotSidebarFolders(runtime)
      requireFolder(current, params.folderId)
      const state = saveRuntimeBotSidebarFolders(runtime, {
        ...current,
        folders: renameBotSidebarFolder(current.folders, params.folderId, params.name)
      })
      return {
        folder: state.folders.find((folder) => folder.id === params.folderId)!,
        botSidebarFolders: state
      }
    }
  }),
  defineMethod({
    name: 'bots.folders.move',
    permission: 'workspace',
    share: 'not-shared',
    params: BotSidebarFolderMoveParams,
    handler: (params, { runtime }) => {
      const current = readRuntimeBotSidebarFolders(runtime)
      requireFolder(current, params.folderId)
      if (!canMoveBotSidebarFolder(current.folders, params.folderId, params.parentId)) {
        throw new InvalidArgumentError('A folder cannot move inside itself')
      }
      const state = saveRuntimeBotSidebarFolders(runtime, {
        ...current,
        folders: moveBotSidebarFolder(current.folders, params.folderId, params.parentId)
      })
      return {
        folder: state.folders.find((folder) => folder.id === params.folderId)!,
        botSidebarFolders: state
      }
    }
  }),
  defineMethod({
    name: 'bots.folders.delete',
    permission: 'workspace',
    share: 'not-shared',
    params: BotSidebarFolderDeleteParams,
    handler: (params, { runtime }) => {
      const current = readRuntimeBotSidebarFolders(runtime)
      if (!indexBotSidebarFolders(current.folders).has(params.folderId)) {
        return { deleted: false, botSidebarFolders: current }
      }
      const removed = removeBotSidebarFolder(current.folders, current.placements, params.folderId)
      const state = saveRuntimeBotSidebarFolders(runtime, { ...current, ...removed })
      return { deleted: true, botSidebarFolders: state }
    }
  }),
  defineMethod({
    name: 'bots.folders.place',
    permission: 'workspace',
    share: 'not-shared',
    params: BotSidebarFolderPlaceParams,
    handler: (params, { runtime }) => {
      const current = readRuntimeBotSidebarFolders(runtime)
      if (params.folderId != null) {
        requireFolder(current, params.folderId)
      }
      const entryKey = resolveEntryKey(params.entryKey)
      const state = saveRuntimeBotSidebarFolders(runtime, {
        ...current,
        placements: withBotSidebarFolderPlacement(current.placements, entryKey, params.folderId)
      })
      return {
        entryKey,
        folderId: state.placements[entryKey],
        botSidebarFolders: state
      }
    }
  }),
  defineMethod({
    name: 'bots.groups.move',
    permission: 'workspace',
    share: 'not-shared',
    params: BotSidebarGroupMoveParams,
    handler: (params, { runtime }) => {
      const current = readRuntimeBotSidebarFolders(runtime)
      const groupKey = resolveEntryKey(params.groupKey)
      const parentKey = params.parentKey === null ? null : resolveEntryKey(params.parentKey)
      requireLocalGroup(runtime, groupKey)
      if (parentKey !== null) {
        requireLocalGroup(runtime, parentKey)
        if (getBotSidebarGroupPath(current.groupParents, parentKey).includes(groupKey)) {
          throw new InvalidArgumentError('A group cannot move inside itself')
        }
      }
      const state = saveRuntimeBotSidebarFolders(runtime, {
        ...current,
        groupParents: moveBotSidebarGroup(current.groupParents, groupKey, parentKey)
      })
      return {
        groupKey,
        parentKey,
        botSidebarFolders: state
      }
    }
  })
] as const

/** Deletes a room's sidebar parent links after its own record is gone. */
export function removeDeletedBotGroupFromSidebar(
  runtime: RpcContext['runtime'],
  groupId: string
): void {
  try {
    const current = readRuntimeBotSidebarFolders(runtime)
    const groupParents = removeBotSidebarGroup(
      current.groupParents,
      `${LOCAL_EXECUTION_HOST_ID}/${groupId}`
    )
    if (groupParents !== current.groupParents) {
      runtime.updateUIState({ botSidebarFolders: { ...current, groupParents } })
    }
  } catch {
    // The room deletion already succeeded; stale sidebar links normalize away when state is readable.
  }
}
