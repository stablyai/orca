import { join } from 'node:path'
import {
  BACKGROUND_WORKTREE_FS_PRIORITY,
  withBackgroundWorktreeFsSlot
} from '../../../lib/worktree-background-fs-semaphore'
import type { WorktreeBasePollEvent } from '../creation/worktree-base-directory-poller'
import { gitCommonFileSignature } from './worktree-git-common-entry-snapshot'
import { PRIMARY_CHECKOUT_METADATA_FILES } from './worktree-git-common-metadata-files'

export type PrimaryMetadataSnapshot = {
  signatures: Map<string, string>
  statusRefPaths: Set<string>
}

export async function snapshotPrimaryCheckoutMetadata(
  commonDirPath: string,
  refPaths: readonly string[],
  includePrimary: boolean,
  signal?: AbortSignal
): Promise<PrimaryMetadataSnapshot> {
  const signatures = new Map<string, string>()
  const statusRefPaths = new Set(refPaths)
  const paths = [
    ...(includePrimary
      ? PRIMARY_CHECKOUT_METADATA_FILES.map((name) => join(commonDirPath, name))
      : []),
    ...statusRefPaths
  ]
  await withBackgroundWorktreeFsSlot(
    async () => {
      for (const filePath of paths) {
        const signature = await gitCommonFileSignature(filePath, signal)
        if (signature !== null) {
          signatures.set(filePath, signature)
        }
      }
    },
    { priority: BACKGROUND_WORKTREE_FS_PRIORITY.background, scopeKey: commonDirPath, signal }
  )
  return { signatures, statusRefPaths }
}

function classifyMetadataSignatureDiff(
  prevSignature: string | undefined,
  nextSignature: string | undefined
): WorktreeBasePollEvent['type'] | null {
  if (prevSignature === undefined && nextSignature === undefined) {
    return null
  }
  if (prevSignature === undefined) {
    return 'create'
  }
  if (nextSignature === undefined) {
    return 'delete'
  }
  return prevSignature === nextSignature ? null : 'update'
}

export function diffPrimaryMetadata(
  prev: PrimaryMetadataSnapshot,
  next: PrimaryMetadataSnapshot
): WorktreeBasePollEvent[] {
  const events: WorktreeBasePollEvent[] = []
  const paths = new Set([...prev.signatures.keys(), ...next.signatures.keys()])
  for (const path of paths) {
    const isStatusRef = prev.statusRefPaths.has(path) || next.statusRefPaths.has(path)
    if (isStatusRef && (!prev.statusRefPaths.has(path) || !next.statusRefPaths.has(path))) {
      continue
    }
    const type = classifyMetadataSignatureDiff(prev.signatures.get(path), next.signatures.get(path))
    if (type) {
      events.push({ type, path })
    }
  }
  return events
}
