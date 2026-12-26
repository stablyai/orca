import { buildExcludePathPrefixes } from '../../../../shared/quick-open/quick-open-filter'
import { FileInventoryCapacityError } from '../../../../shared/file-listing/file-inventory-budget'
import { RipgrepFilenameError } from '../../../../shared/ripgrep/ripgrep-filename-decoder'
import { RipgrepUnavailableError } from '../../../../shared/ripgrep/ripgrep-process-availability'

/** An ignored pass that timed out or failed transiently; a broken rg, bad name or full budget is not. */
export function isDroppableIgnoredPassFailure(error: unknown): boolean {
  return !(
    error instanceof RipgrepUnavailableError ||
    error instanceof RipgrepFilenameError ||
    error instanceof FileInventoryCapacityError
  )
}

/** Excludes as given and as realpathed, so nested linked worktrees are pruned under either root. */
export function quickOpenListingExcludePrefixes(
  rootPath: string,
  authorizedRootPath: string,
  excludePaths: string[] | undefined
): string[] {
  return [
    ...new Set([
      ...buildExcludePathPrefixes(rootPath, excludePaths),
      ...buildExcludePathPrefixes(authorizedRootPath, excludePaths)
    ])
  ]
}

/**
 * Orders a Quick Open listing's rg passes. Source files get first claim on bounded result and
 * transport budgets; the broader ignored-file pass runs only when it is the whole listing or
 * there is room left, and a bounded name-filtered listing keeps its primary matches if it fails.
 */
export async function runQuickOpenListingPasses(input: {
  runRg: (args: string[]) => Promise<void>
  primary: string[]
  ignoredPass: string[]
  includeIgnored: boolean | undefined
  /** Candidate membership or an unbounded inventory: one broader pass is enough. */
  singleBroadPass: boolean
  hasRoom: () => boolean
  /** Whether a failed ignored pass may be dropped, keeping primary matches. */
  keepPrimaryOnIgnoredFailure: (error: unknown) => boolean
}): Promise<void> {
  if (input.includeIgnored === false) {
    await input.runRg(input.primary)
    return
  }
  if (input.singleBroadPass) {
    await input.runRg(input.ignoredPass)
    return
  }
  await input.runRg(input.primary)
  if (!input.hasRoom()) {
    return
  }
  await input.runRg(input.ignoredPass).catch((error: unknown) => {
    if (!input.keepPrimaryOnIgnoredFailure(error)) {
      throw error
    }
  })
}
