import type { AiVaultScanOptions, FileWithMtime } from '../session-scanner-types'
import type { SessionContentRevision } from './session-file-observation'

/** Shared discovery rules constrain which paths the delete validator accepts. */
export type AiVaultAgentSource = {
  // Resolve lazily: module-time Grok resolution breaks cross-chunk initialization ordering.
  rootDirs: (options: AiVaultScanOptions, wslHomeDirs: readonly string[]) => string[]
  extensions: readonly string[]
  filePredicate?: (filePath: string, rootDir: string, options?: AiVaultScanOptions) => boolean
  // Narrows filePredicate for one scan; the delete validator accepts everything filePredicate does.
  scanFilePredicate?: (
    options: AiVaultScanOptions
  ) => (filePath: string, rootDir: string) => boolean
  selectFiles?: (files: readonly FileWithMtime[]) => FileWithMtime[]
  // Sidecar stats affect freshness and recency; async resolution supports non-derived paths.
  contentDependencyPath?: (filePath: string) => string | undefined | Promise<string | undefined>
  contentRevision?: SessionContentRevision
  // Return false to skip a directory; depth 0 is a child of the root.
  directoryPredicate?: (
    name: string,
    depth: number,
    parent: string,
    options?: AiVaultScanOptions
  ) => boolean
  // Share the per-agent limit across alternate roots for one install.
  mergeRootDiscoveries?: boolean
  // Skip a root that resolves (symlink or junction) to an earlier one.
  dedupeRealRootDirs?: boolean
}
