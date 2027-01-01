import {
  captureEditorFileOperationProvenance,
  getExpectedSshConnectionGeneration,
  getOwnerChangedMessage,
  type EditorFileOperationProvenance
} from './editor-file-operation-provenance'

import {
  parseExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { resolveWorkspaceDirectory } from '../../workspace/paths/workspace-directory'
import { getFileConnectionOwnerFromState } from '../../workspace/ownership/connection-owner-resolution'
import {
  captureWorktreeOperationGenerationSnapshot,
  captureWorktreeOperationMachineContinuity,
  holdWorktreeOperationGenerationSnapshot,
  refreshWorktreeOperationTransportSnapshot
} from '../../workspace/ownership/worktree-operation-generation'
import { firstOpenFileById } from '@/store/slices/editor/tabs/workspace-editor-files'
import {
  editorFileChildRoute,
  editorFileChildAuthority,
  assertEditorFileOwnerCurrent,
  captureEditorFileOperationForOwner
} from './editor-file-child-owner'

import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'

export function getEditorFileOperationContext(
  ...args: Parameters<typeof getEditorFileReadContext>
) {
  const context = getEditorFileReadContext(...args)
  if (
    !context.expectedExecutionHostId ||
    (context.expectedSshTargetId && context.expectedSshConnectionGeneration === undefined)
  ) {
    throw new Error(getOwnerChangedMessage())
  }
  return { ...context, expectedExecutionHostId: context.expectedExecutionHostId }
}

export function getEditorFileReadContext(
  state: AppState,
  file: {
    worktreeId: string
    filePath?: string
    runtimeEnvironmentId?: string | null
    externalSshTargetId?: string
    executionHostId?: ExecutionHostId
    operationProvenance?: EditorFileOperationProvenance
  },
  worktreePath: string | null
): {
  target: RuntimeClientTarget
  worktreeId: string
  worktreePath: string | null
  connectionId?: string
  expectedSshTargetId?: string
  expectedSshConnectionGeneration?: number
  expectedExecutionHostId?: 'local' | `ssh:${string}`
} {
  const provenance = file.operationProvenance
    ? captureEditorFileOperationForOwner(state, file, file.operationProvenance)
    : captureEditorFileOperationProvenance(
        state,
        file.worktreeId,
        file.runtimeEnvironmentId,
        file.runtimeEnvironmentId !== undefined,
        file.externalSshTargetId
          ? toSshExecutionHostId(file.externalSshTargetId)
          : file.executionHostId
      )
  const route = provenance.generation.route
  const workspaceScope = parseWorkspaceKey(file.worktreeId)
  const resolvedWorktreePath =
    (worktreePath?.trim() ? worktreePath : null) ??
    (workspaceScope?.type === 'folder'
      ? resolveWorkspaceDirectory(state, file.worktreeId, route.executionHostId)
      : null)
  return editorFileReadContext(file, provenance, resolvedWorktreePath)
}

function editorFileReadContext(
  file: Parameters<typeof getEditorFileReadContext>[1],
  provenance: EditorFileOperationProvenance,
  resolvedWorktreePath: string | null
) {
  const route = provenance.generation.route
  const host = parseExecutionHostId(provenance.generation.authority?.at ?? route.executionHostId)
  const externalSshTargetId = file.externalSshTargetId?.trim()
  if (
    externalSshTargetId &&
    (host?.kind !== 'ssh' ||
      route.runtimeEnvironmentId !== null ||
      host.targetId !== externalSshTargetId)
  ) {
    throw new Error(getOwnerChangedMessage())
  }
  return {
    target: runtimeTargetForOwnerEnvironment(route.runtimeEnvironmentId),
    worktreeId: file.worktreeId,
    worktreePath: resolvedWorktreePath,
    ...(host
      ? { expectedExecutionHostId: host.kind === 'ssh' ? host.id : ('local' as const) }
      : {}),
    ...(route.runtimeEnvironmentId === null && host?.kind === 'ssh'
      ? { connectionId: host.targetId }
      : {}),
    ...(host?.kind === 'ssh' ? { expectedSshTargetId: host.targetId } : {}),
    ...(provenance.expectedSshConnectionGeneration === undefined
      ? {}
      : { expectedSshConnectionGeneration: provenance.expectedSshConnectionGeneration })
  }
}

export function isSameEditorFileOperationIdentity(file: OpenFile, live: OpenFile): boolean {
  return (
    file.id === live.id &&
    file.worktreeId === live.worktreeId &&
    file.filePath === live.filePath &&
    file.relativePath === live.relativePath &&
    file.mode === live.mode &&
    file.runtimeEnvironmentId === live.runtimeEnvironmentId &&
    file.externalSshTargetId === live.externalSshTargetId &&
    file.executionHostId === live.executionHostId &&
    (!file.operationProvenance || file.operationProvenance === live.operationProvenance)
  )
}

export function acquireEditorFileOperation(
  getState: () => AppState,
  file: OpenFile,
  resource?: { filePath: string; worktreePath: string | null }
) {
  const selectChild = (state: AppState) =>
    getFileConnectionOwnerFromState(state, file.worktreeId, resource?.filePath ?? file.filePath)
      ?.repo
  const child = selectChild(getState())
  const selectedFile = child
    ? getState().openFiles.find((live) => isSameEditorFileOperationIdentity(file, live))
    : getState().acquireEditorFileOperationProvenance(file)
  if (!selectedFile) {
    throw new Error(getOwnerChangedMessage())
  }
  const state = getState()
  const route = editorFileChildRoute(child)
  const selectedProvenance = route
    ? {
        generation: captureWorktreeOperationGenerationSnapshot(
          route,
          editorFileChildAuthority(child)
        ),
        ownershipProjection: 'explicit' as const,
        ...(child ? { childRepo: { id: child.id, path: child.path } } : {}),
        expectedSshConnectionGeneration: getExpectedSshConnectionGeneration(
          state,
          route,
          editorFileChildAuthority(child)
        )
      }
    : undefined
  const captured =
    child && !resource
      ? getState().acquireEditorFileOperationProvenance(selectedFile, selectedProvenance)
      : selectedFile
  const ownerProvenance =
    resource && resource.filePath !== captured.filePath
      ? (selectedProvenance ?? captured.operationProvenance)
      : (captured.operationProvenance ?? selectedProvenance)
  if (
    !ownerProvenance ||
    (child &&
      captured.runtimeEnvironmentId !== undefined &&
      captured.runtimeEnvironmentId !== ownerProvenance.generation.route.runtimeEnvironmentId)
  ) {
    throw new Error(getOwnerChangedMessage())
  }
  const provenance = captureEditorFileOperationForOwner(
    state,
    { worktreeId: captured.worktreeId, filePath: resource?.filePath ?? captured.filePath },
    ownerProvenance
  )
  const resolveOwnerDirectory = (current: AppState): string | null => {
    const scope = parseWorkspaceKey(captured.worktreeId)
    if (provenance.childRepo && scope?.type === 'folder') {
      const folders = selectFolderWorkspaces(current).filter(
        (folder) => folder.id === scope.folderWorkspaceId
      )
      return folders.length === 1 ? folders[0].folderPath : null
    }
    const qualified = resolveWorkspaceDirectory(
      current,
      captured.worktreeId,
      provenance.generation.route.executionHostId
    )
    if (qualified || provenance.ownershipProjection !== 'legacy') {
      return qualified
    }
    const paths = new Set(
      [
        ...Object.values(selectWorktreesByRepo(current) ?? {}).flat(),
        ...Object.values(selectDetectedWorktreesByRepo(current) ?? {}).flatMap(
          (listing) => listing.worktrees
        )
      ]
        .filter((row) => row.id === captured.worktreeId)
        .map((row) => row.path || null)
    )
    return paths.size === 1 ? (paths.values().next().value ?? null) : null
  }
  const ownerDirectory = resolveOwnerDirectory(state)
  const directory = resource?.worktreePath ?? ownerDirectory
  const context = editorFileReadContext(captured, provenance, directory)
  const machineContinuity = captureWorktreeOperationMachineContinuity(
    provenance.generation.route.runtimeEnvironmentId
  )
  const mutationContext = () => {
    if (
      !context.expectedExecutionHostId ||
      (context.expectedSshTargetId && context.expectedSshConnectionGeneration === undefined)
    ) {
      throw new Error(getOwnerChangedMessage())
    }
    return { ...context, expectedExecutionHostId: context.expectedExecutionHostId }
  }
  const createHandle = (initialProvenance: EditorFileOperationProvenance) => {
    let activeProvenance = initialProvenance
    const assertAuthorityCurrent = (provenRuntimeId?: string): void => {
      const current = getState()
      if (
        provenRuntimeId !== undefined &&
        machineContinuity?.registered &&
        !machineContinuity.isProven()
      ) {
        throw new Error(getOwnerChangedMessage())
      }
      const nextGeneration = holdWorktreeOperationGenerationSnapshot(
        activeProvenance.generation,
        provenRuntimeId,
        machineContinuity
      )
      const candidate =
        nextGeneration === activeProvenance.generation
          ? activeProvenance
          : { ...activeProvenance, generation: nextGeneration }
      assertEditorFileOwnerCurrent(
        current,
        { ...captured, filePath: resource?.filePath ?? captured.filePath },
        candidate
      )
      if (resolveOwnerDirectory(current) !== ownerDirectory) {
        throw new Error(getOwnerChangedMessage())
      }
      activeProvenance = candidate
    }
    const assertCurrent = (provenRuntimeId?: string): void => {
      const current = getState()
      const live = firstOpenFileById(current.openFiles, file.id)
      if (!live || !isSameEditorFileOperationIdentity(captured, live)) {
        throw new Error(getOwnerChangedMessage())
      }
      assertAuthorityCurrent(provenRuntimeId)
    }
    return {
      file: captured,
      provenance: initialProvenance,
      context,
      mutationContext,
      assertAuthorityCurrent,
      assertCurrent,
      activeConnectionGeneration: () => activeProvenance.generation.runtimeConnectionGeneration,
      forkForSave
    }
  }
  function forkForSave(requireTabCurrent = false): ReturnType<typeof createHandle> {
    const nextGeneration = refreshWorktreeOperationTransportSnapshot(
      provenance.generation,
      machineContinuity
    )
    if (!nextGeneration) {
      throw new Error(getOwnerChangedMessage())
    }
    const nextProvenance =
      nextGeneration === provenance.generation
        ? provenance
        : { ...provenance, generation: nextGeneration }
    const handle = createHandle(nextProvenance)
    if (requireTabCurrent) {
      handle.assertCurrent()
    } else {
      handle.assertAuthorityCurrent()
    }
    return handle
  }
  const operation = createHandle(provenance)
  operation.assertCurrent()
  return operation
}
