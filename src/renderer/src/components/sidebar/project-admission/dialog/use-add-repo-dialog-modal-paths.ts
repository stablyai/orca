import { useMemo } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  readDroppedHostPath,
  type DroppedHostPath
} from '@/runtime/hosts/wsl/add-repo-wsl-host-folder-picker'
import type { AddRepoDialogEntryRequest } from './add-repo-dialog-types'
import { addRepoDialogPreferredHostId } from './add-repo-dialog-preferred-host'

function isExecutionHostId(value: unknown): value is ExecutionHostId {
  return typeof value === 'string' && parseExecutionHostId(value) !== null
}

function readModalEntryRequest(value: unknown): AddRepoDialogEntryRequest | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  const record: Record<string, unknown> = { ...value }
  if (typeof record.id !== 'number') {
    return null
  }
  if (
    (record.kind === 'clone' || record.kind === 'create' || record.kind === 'browse-runtime') &&
    (record.hostId === null || isExecutionHostId(record.hostId))
  ) {
    return record.kind === 'clone' && typeof record.cloneUrl === 'string'
      ? { id: record.id, kind: record.kind, hostId: record.hostId, cloneUrl: record.cloneUrl }
      : { id: record.id, kind: record.kind, hostId: record.hostId }
  }
  if (!isExecutionHostId(record.hostId)) {
    return null
  }
  if (
    record.kind === 'picked-local-paths' &&
    Array.isArray(record.paths) &&
    record.paths.every((entry): entry is string => typeof entry === 'string')
  ) {
    return { id: record.id, kind: 'picked-local-paths', hostId: record.hostId, paths: record.paths }
  }
  return null
}

/** Paths and direct-entry requests the dialog was opened with. */
export function useAddRepoDialogModalPaths(
  hosted: boolean,
  hostedEntryRequest?: AddRepoDialogEntryRequest | null
): {
  droppedLocalPath: string
  pickedLocalPaths: readonly string[] | null
  droppedHostPath: DroppedHostPath | null
  preferredHostId: ExecutionHostId | null
  entryRequest: AddRepoDialogEntryRequest | null
  /** Set when a project group's header opened the dialog. */
  projectGroupId: string | undefined
} {
  const droppedLocalPath = useAppStoreKey('modalData', (modalData) =>
    !hosted && typeof modalData.droppedLocalPath === 'string' ? modalData.droppedLocalPath : ''
  )
  // A Windows drive folder refused by a WSL host, reopened here for this computer.
  const addOnThisComputerPath = useAppStoreKey('modalData', (modalData) =>
    !hosted && typeof modalData.addOnThisComputerPath === 'string'
      ? modalData.addOnThisComputerPath
      : ''
  )
  const droppedHostPathData = useAppStoreKey('modalData', (modalData) =>
    hosted ? undefined : modalData.droppedHostPath
  )
  const storeEntryRequestData = useAppStoreKey('modalData', (modalData) =>
    hosted ? undefined : modalData.entryRequest
  )
  const projectGroupId = useAppStoreKey('modalData', (modalData) =>
    !hosted && typeof modalData.projectGroupId === 'string' ? modalData.projectGroupId : undefined
  )
  // A group only takes projects saved on its own host.
  const projectGroupHostId = useAppStoreKey('modalData', (modalData) =>
    !hosted && isExecutionHostId(modalData.projectGroupHostId) ? modalData.projectGroupHostId : null
  )
  const entryRequest = useMemo(
    () => (hosted ? (hostedEntryRequest ?? null) : readModalEntryRequest(storeEntryRequestData)),
    [hosted, hostedEntryRequest, storeEntryRequestData]
  )
  const droppedHostPath = useMemo(
    () => readDroppedHostPath({ droppedHostPath: droppedHostPathData }),
    [droppedHostPathData]
  )
  const pickedLocalPaths = entryRequest?.kind === 'picked-local-paths' ? entryRequest.paths : null
  const localPath = droppedLocalPath || addOnThisComputerPath
  return {
    droppedLocalPath: localPath,
    pickedLocalPaths,
    droppedHostPath,
    preferredHostId: addRepoDialogPreferredHostId({
      entryRequest,
      droppedHostPath,
      droppedLocalPath: localPath,
      projectGroupHostId
    }),
    entryRequest,
    projectGroupId
  }
}
