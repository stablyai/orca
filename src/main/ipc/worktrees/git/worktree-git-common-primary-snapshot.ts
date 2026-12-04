import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { WorktreeBasePollEvent } from '../creation/worktree-base-directory-poller'
import { PRIMARY_CHECKOUT_METADATA_FILES } from './worktree-git-common-metadata-files'

export type PrimaryMetadataSnapshot = {
  signatures: Map<string, string>
  statusRefPaths: Set<string>
}

export async function snapshotPrimaryCheckoutMetadata(
  commonDirPath: string,
  refPaths: readonly string[],
  includePrimary: boolean
): Promise<PrimaryMetadataSnapshot> {
  const signatures = new Map<string, string>()
  const statusRefPaths = new Set(refPaths)
  const paths = [
    ...(includePrimary
      ? PRIMARY_CHECKOUT_METADATA_FILES.map((name) => join(commonDirPath, name))
      : []),
    ...statusRefPaths
  ]
  await Promise.all(
    paths.map(async (filePath) => {
      try {
        const value = await stat(filePath)
        if (value.isFile()) {
          signatures.set(filePath, `${value.mtimeMs}:${value.ctimeMs}:${value.ino}:${value.size}`)
        }
      } catch {
        // Missing dynamic leaves remain selected so later creation is visible.
      }
    })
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
