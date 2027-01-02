import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { folderWorkspaceOwnerTarget } from '@/store/folder-workspaces/folder-workspace-routing'
import {
  resolveQualifiedIndexedFolderWorkspace,
  selectFolderWorkspaceOnHost
} from '@/store/workspaces/catalog/folder-workspace-record-index'
import { getWorktreeDeleteStateKey } from '@/store/slices/worktrees/teardown/worktree-delete-state'
import {
  currentWindowKey,
  ownerWindowKeyOfWorkspace
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  findFolderWorkspaceOwner,
  getExecutionHostIdForFolderWorkspace
} from '@/lib/workspace/ownership/folder-workspace-runtime-owner'
import { readRuntimeDirectory } from '@/runtime/files/reads/runtime-directory-read'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { captureRuntimeTargetPairing } from '@/runtime/rpc/environment-revisions/runtime-target-pairing'
import { folderWorkspaceRepoId } from '#shared/folder-workspaces/folder-workspace-worktree'
import { UNNAMED_THREAD_HOME } from '#shared/folder-workspaces/thread-home'
import { isThreadWorktree } from '#shared/folder-workspaces/thread-home-worktree'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { folderWorkspaceKey, parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { Worktree } from '#shared/worktree/types'
import {
  blockRemovalForUnsavedFiles,
  blockRemovalForUnsavedFilesInAnyWindow
} from './removal-unsaved-files'
import { collectRemovalLostTexts } from './removal-lost-texts'
import { deleteFolderWorkspaceUnlessUnsaved } from './folder-workspace-delete'
import { waitForNativeChatComposerDrafts } from '@/store/native-chat/drafts/native-chat-composer-draft-load'
import { areNativeChatComposerDraftsLoaded } from '@/store/native-chat/drafts/native-chat-composer-draft-listing'

/** One thread without a project: its tabs and the folder Orca made for it. */
export type ThreadDeleteTarget = {
  folderWorkspaceId: string
  executionHostId: ExecutionHostId
  folderPath: string
  ownerChanged: () => boolean
}

export type ThreadDeleteModalData = {
  targets: readonly ThreadDeleteTarget[]
  name: string
  /** Folders on this computer that have, or may have, files. Deleting keeps them. */
  keptFolders: readonly { name: string; path: string }[]
  /** The other computers whose folders keep such files. */
  keepsFilesOn: readonly ExecutionHostId[]
  /** False when bulk-deleting or when confirmation was forced despite skipDeleteThreadConfirm. */
  allowSkipConfirm?: boolean
}

const FOLDER_READ_TIMEOUT_MS = 2_000
const SYSTEM_FILES = new Set(['.DS_Store', 'desktop.ini', 'Thumbs.db'])

let inspecting = false

export function threadDeleteTargets(
  threads: readonly Pick<Worktree, 'id' | 'hostId' | 'path'>[]
): ThreadDeleteTarget[] {
  return threads.flatMap(({ id, hostId, path }) => {
    const scope = parseWorkspaceKey(id)
    if (scope?.type !== 'folder') {
      return []
    }
    const folderWorkspaceId = scope.folderWorkspaceId
    const resolved = resolveQualifiedIndexedFolderWorkspace(
      useAppStore.getState(),
      folderWorkspaceId,
      hostId
    )
    const executionHostId =
      resolved.kind === 'selected' ? resolved.value.hostId : (hostId ?? 'local')
    const route = () =>
      folderWorkspaceOwnerTarget(useAppStore.getState(), folderWorkspaceId, executionHostId)
    const initial = route()
    const owner = initial && getRuntimeTargetHostId(initial)
    const pairing = initial && captureRuntimeTargetPairing(initial)
    const profile = useAppStore.getState().activeOrcaProfileId
    return [
      {
        folderWorkspaceId,
        executionHostId,
        folderPath: path,
        ownerChanged: () => {
          const current = route()
          return (
            resolved.kind !== 'selected' ||
            ownerWindowKeyOfWorkspace(id, executionHostId) !== currentWindowKey() ||
            !current ||
            !pairing?.isCurrent() ||
            profile !== useAppStore.getState().activeOrcaProfileId ||
            owner !== getRuntimeTargetHostId(current)
          )
        }
      }
    ]
  })
}

function ownerHostId(state: AppState, target: ThreadDeleteTarget): ExecutionHostId {
  return getExecutionHostIdForFolderWorkspace(
    state,
    target.folderWorkspaceId,
    target.executionHostId
  )
}

function threadName(state: AppState, target: ThreadDeleteTarget): string {
  const host = ownerHostId(state, target)
  const name = selectFolderWorkspaceOnHost(state, target.folderWorkspaceId, host)?.name
  return !name || name === UNNAMED_THREAD_HOME ? translate('threads.untitled', 'New thread') : name
}

function purgeTarget(target: ThreadDeleteTarget) {
  return { id: folderWorkspaceKey(target.folderWorkspaceId), hostId: target.executionHostId }
}

function currentTarget(state: AppState, target: ThreadDeleteTarget) {
  const { folderWorkspaceId, executionHostId, folderPath } = target
  const row = findFolderWorkspaceOwner(state, folderWorkspaceId, executionHostId)
  const route = folderWorkspaceOwnerTarget(state, folderWorkspaceId, executionHostId)
  return !target.ownerChanged() &&
    row &&
    route &&
    row.folderPath === folderPath &&
    ownerHostId(state, target) === executionHostId &&
    isThreadWorktree({
      id: folderWorkspaceKey(folderWorkspaceId),
      repoId: folderWorkspaceRepoId(row.projectGroupId),
      path: folderPath
    })
    ? route
    : null
}

function localThread(state: AppState, target: ThreadDeleteTarget) {
  return target.executionHostId === 'local' && currentTarget(state, target)?.kind === 'local'
}

function blocked(targets: readonly ThreadDeleteTarget[]) {
  const names = targets.map((target) => threadName(useAppStore.getState(), target)).join(', ')
  return blockRemovalForUnsavedFilesInAnyWindow(
    useAppStore.getState,
    targets.map(purgeTarget),
    names,
    names
  )
}

/** A folder that can't be read in time counts as having files. */
async function mayHaveFiles(target: ThreadDeleteTarget): Promise<boolean> {
  const route = currentTarget(useAppStore.getState(), target)
  if (!route || (route.kind === 'local' && target.executionHostId !== 'local')) {
    return true
  }
  const { folderPath } = target
  const entries = readRuntimeDirectory(
    { target: route, worktreeId: purgeTarget(target).id, worktreePath: folderPath },
    folderPath
  ).catch(() => null)
  const list = await withTimeout(entries, FOLDER_READ_TIMEOUT_MS, null)
  return !list || list.some(({ name }) => !SYSTEM_FILES.has(name))
}

function canSkipThreadDeleteConfirm(state: AppState, target: ThreadDeleteTarget): boolean {
  if (!areNativeChatComposerDraftsLoaded()) {
    return false
  }
  const lost = collectRemovalLostTexts(state, [purgeTarget(target)])
  return lost.chatDrafts === 0 && lost.keptFiles.length === 0
}

async function ask(targets: readonly ThreadDeleteTarget[]) {
  const [hasFiles] = await Promise.all([
    Promise.all(targets.map(mayHaveFiles)),
    waitForNativeChatComposerDrafts(FOLDER_READ_TIMEOUT_MS)
  ])
  const withFiles = targets.filter((_, index) => hasFiles[index])
  const state = useAppStore.getState()
  if (state.activeModal !== 'none') {
    return
  }
  if (targets.some((target) => !currentTarget(state, target))) {
    toast.error(translate('threads.deleteError', 'Could not delete the thread.'))
    return
  }
  const data: ThreadDeleteModalData = {
    targets,
    name: threadName(state, targets[0]),
    keptFolders: withFiles
      .filter((target) => localThread(state, target))
      .map((target) => ({ name: threadName(state, target), path: target.folderPath })),
    keepsFilesOn: [
      ...new Set(
        withFiles
          .filter((target) => !localThread(state, target))
          .map((target) => target.executionHostId)
      )
    ],
    allowSkipConfirm: targets.length === 1 && !state.settings?.skipDeleteThreadConfirm
  }
  state.openModal('delete-thread', data)
}

async function askWithGuard(targets: readonly ThreadDeleteTarget[]): Promise<void> {
  if (inspecting || !targets.length || useAppStore.getState().activeModal !== 'none') {
    return
  }
  inspecting = true
  try {
    await ask(targets)
  } finally {
    inspecting = false
  }
}

export async function requestThreadDelete(targets: readonly ThreadDeleteTarget[]): Promise<void> {
  if (inspecting || !targets.length || useAppStore.getState().activeModal !== 'none') {
    return
  }
  inspecting = true
  try {
    if (await blocked(targets)) {
      return
    }
    if (targets.length === 1 && useAppStore.getState().settings?.skipDeleteThreadConfirm) {
      await waitForNativeChatComposerDrafts(FOLDER_READ_TIMEOUT_MS)
      const state = useAppStore.getState()
      if (state.activeModal !== 'none') {
        return
      }
      if (canSkipThreadDeleteConfirm(state, targets[0])) {
        // Queue synchronously before releasing `inspecting` so a double-click cannot start a second delete.
        void runDeleteThreadWorkspaces(targets, { skipConfirm: true })
        return
      }
    }
    await ask(targets)
  } finally {
    inspecting = false
  }
}

export async function deleteThreadWorkspaces(
  targets: readonly ThreadDeleteTarget[]
): Promise<void> {
  if (await blocked(targets)) {
    return
  }
  await runDeleteThreadWorkspaces(targets)
}

async function runDeleteThreadWorkspaces(
  targets: readonly ThreadDeleteTarget[],
  options?: { skipConfirm?: boolean }
): Promise<void> {
  const skipConfirm = options?.skipConfirm === true
  const state = useAppStore.getState()
  const rows = targets.map((target) => {
    const { id, hostId } = purgeTarget(target)
    return {
      target,
      key: getWorktreeDeleteStateKey(state, id, hostId),
      name: threadName(state, target)
    }
  })
  if (rows.some(({ key }) => state.deleteStateByWorktreeId[key]?.isDeleting)) {
    return
  }
  state.markWorktreesQueuedForDeletion(targets.map(purgeTarget))
  const failed: string[] = []
  const reask: ThreadDeleteTarget[] = []
  for (const { target, key, name } of rows) {
    let needsConfirm = false
    try {
      const deleted = await deleteFolderWorkspaceUnlessUnsaved(
        useAppStore.getState,
        target.folderWorkspaceId,
        target.executionHostId,
        {
          threadDelete: {
            blocked: () => blocked([target]),
            stillValid: () => {
              const current = useAppStore.getState()
              if (
                currentTarget(current, target) === null ||
                blockRemovalForUnsavedFiles(useAppStore.getState, [purgeTarget(target)], name)
              ) {
                return false
              }
              if (skipConfirm && !canSkipThreadDeleteConfirm(current, target)) {
                needsConfirm = true
                return false
              }
              return true
            },
            ...(skipConfirm ? { preserveUnsentChatDrafts: true } : {})
          }
        }
      )
      if (needsConfirm) {
        reask.push(target)
      } else if (deleted === false) {
        failed.push(name)
      }
    } catch (error) {
      console.error('[threads] Failed to delete thread', error)
      failed.push(name)
    } finally {
      // The original key still names the mark after the catalog row disappears.
      state.clearWorktreeDeleteState(key)
    }
  }
  for (const name of failed) {
    toast.error(translate('threads.deleteError', 'Could not delete the thread.'), {
      description: name
    })
  }
  if (reask.length > 0) {
    await askWithGuard(reask)
  }
}
