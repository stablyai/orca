import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import type { RuntimeWorkspaceFileRoute } from '@/lib/files/access/runtime-workspace-file-route'
import {
  migrateRestoredEditorFileOwner,
  restoredOwnerMigrationErrorMessage
} from '../file-ownership/migrate-restored-editor-file-owner'
import type { FileContent } from './editor-panel-content-types'

export async function reownRestoredEditorFile(args: {
  id: string
  route: RuntimeWorkspaceFileRoute
  environmentId: string | null
  generation: number
  generationRef: MutableRefObject<Record<string, number>>
  counterRef: MutableRefObject<number>
  setFileContents: Dispatch<SetStateAction<Record<string, FileContent>>>
}): Promise<void> {
  const { id, route, environmentId, generation, generationRef, counterRef, setFileContents } = args
  const migration = await migrateRestoredEditorFileOwner(id, route, environmentId)
  if (!migration.ok) {
    throw new Error(restoredOwnerMigrationErrorMessage(migration.reason))
  }
  if (generationRef.current[id] !== generation) {
    return
  }
  generationRef.current[id] = ++counterRef.current
  setFileContents((prev) => {
    const next = { ...prev }
    delete next[id]
    return next
  })
}

export function createRestoredEditorFileReowner(
  context: Omit<Parameters<typeof reownRestoredEditorFile>[0], 'route' | 'environmentId'>
) {
  return (route: RuntimeWorkspaceFileRoute, environmentId: string | null) =>
    reownRestoredEditorFile({ ...context, route, environmentId })
}
