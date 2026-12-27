import type { CheckpointGitTarget } from './git-checkpoint-env'
import {
  collectNestedGitAttributesPaths,
  isSafeGitFilterName,
  readFilterAttributeValues
} from './git-checkpoint-lfs-filters'

/** Infer unconfigured `filter=<name>` values bound to checkpoint pointer paths, excluding configured non-LFS and unsafe names. */
export async function inferUnconfiguredLfsFilterNames(input: {
  topTarget: CheckpointGitTarget
  pointerPaths: readonly string[]
  scratchEnv: NodeJS.ProcessEnv
  checkpointCoreAttrsGitArgs: readonly string[]
  liveAttrsEnv?: NodeJS.ProcessEnv
  liveAttrsGitArgs?: readonly string[]
  syncLiveAttributes?: (attrPaths: readonly string[]) => Promise<void>
  configuredNonLfsFilters: ReadonlySet<string>
}): Promise<string[]> {
  if (input.liveAttrsEnv && input.syncLiveAttributes) {
    const nestedAttrs = collectNestedGitAttributesPaths(input.pointerPaths)
    if (nestedAttrs.length > 0) {
      await input.syncLiveAttributes(nestedAttrs)
    }
  }
  const batches = await Promise.all([
    readFilterAttributeValues(input.topTarget, input.pointerPaths, {
      cached: true,
      env: input.scratchEnv
    }),
    input.checkpointCoreAttrsGitArgs.length > 0
      ? readFilterAttributeValues(input.topTarget, input.pointerPaths, {
          cached: true,
          env: input.scratchEnv,
          gitArgs: input.checkpointCoreAttrsGitArgs
        })
      : Promise.resolve([]),
    readFilterAttributeValues(input.topTarget, input.pointerPaths, { env: input.scratchEnv }),
    input.liveAttrsEnv
      ? readFilterAttributeValues(input.topTarget, input.pointerPaths, {
          cached: true,
          env: input.liveAttrsEnv,
          ...(input.liveAttrsGitArgs?.length ? { gitArgs: input.liveAttrsGitArgs } : {})
        })
      : Promise.resolve([])
  ])
  const inferred = new Set<string>()
  for (const batch of batches) {
    for (const { value } of batch) {
      if (
        value &&
        value !== 'unspecified' &&
        value !== 'unset' &&
        value !== 'set' &&
        isSafeGitFilterName(value) &&
        !input.configuredNonLfsFilters.has(value)
      ) {
        inferred.add(value)
      }
    }
  }
  return [...inferred]
}
