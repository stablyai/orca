import type { LinearIssue } from '#shared/linear/issue-types'
import { taskSourceCacheKeyHostId } from '#shared/work-items/task-source-context'
import { taskSourceEnvironmentId } from '@/lib/work-items/task-source-runtime-target'
import { getEnvironmentRuntimeContextKey } from '@/runtime/hosts/observations/provider-runtime-context'
import type { AppState } from '@/store/types'
import type { LinearReadScope } from './linear-slice-scope'

export type ConfirmedLinearIssueWrite = {
  id: string
  /** One entry per edited field; values read together, such as label names and ids, stay together. */
  fields: {
    value: Partial<LinearIssue>
    /** What the issue held before the write, and when the write began. */
    base: Partial<LinearIssue>
    startedAt: number
  }[]
}

/** Brings a saved edit to the issue as other sources of the scope's host hold it, such as a workspace card. */
export function copyLinearIssueWriteToHost(
  { linearIssueCache }: Pick<AppState, 'linearIssueCache'>,
  scope: LinearReadScope,
  write: ConfirmedLinearIssueWrite
): Pick<AppState, 'linearIssueCache'> {
  const next = { ...linearIssueCache }
  for (const [key, entry] of Object.entries(linearIssueCache)) {
    const hostId = taskSourceCacheKeyHostId(key)
    if (
      entry.data?.id !== write.id ||
      hostId === null ||
      (scope.cachePrefix && key.startsWith(`${scope.cachePrefix}::`)) ||
      scope.runtimeContextKey !==
        getEnvironmentRuntimeContextKey(taskSourceEnvironmentId({ hostId }))
    ) {
      continue
    }
    // Zero means edited here or expired; then, as after a later read, a different value may be newer.
    const older = write.fields.filter(
      ({ base, startedAt }) =>
        (entry.fetchedAt > 0 && entry.fetchedAt < startedAt) ||
        Object.entries(base).every(
          ([key, value]) =>
            JSON.stringify(Reflect.get(entry.data ?? {}, key)) === JSON.stringify(value)
        )
    )
    // Expired, so the next read settles what this copy could not know.
    next[key] = {
      data: Object.assign({}, entry.data, ...older.map(({ value }) => value)),
      fetchedAt: 0
    }
  }
  return { linearIssueCache: next }
}
