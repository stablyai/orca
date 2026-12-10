import { useCallback, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { runWithFinally } from '@/lib/run-with-finally'
import {
  getUnstageAllPaths,
  isStageableStatusEntry
} from '../../../../../../shared/source-control/listing/source-control-discard-all-sequence'
import type { NestedSelectionRow } from './use-nested-repository-selection'

type PathsByRepository = Map<string, string[]>

function appendPath(groups: PathsByRepository, repositoryPath: string, path: string): void {
  const paths = groups.get(repositoryPath)
  if (paths) {
    paths.push(path)
  } else {
    groups.set(repositoryPath, [path])
  }
}

/** Stage or unstage the selected rows, grouped per nested repository so each Git call stays scoped. */
export function useNestedRepositoryBulkActions({
  rows,
  selectedKeys,
  indexPaths
}: {
  rows: readonly NestedSelectionRow[]
  selectedKeys: ReadonlySet<string>
  indexPaths: (
    repositoryPath: string,
    filePaths: readonly string[],
    action: 'stage' | 'unstage'
  ) => Promise<void>
}) {
  const [isExecuting, setIsExecuting] = useState(false)

  const { stageGroups, unstageGroups, stageableCount, unstageableCount } = useMemo(() => {
    const stageGroups: PathsByRepository = new Map()
    const unstageGroups: PathsByRepository = new Map()
    let stageableCount = 0
    let unstageableCount = 0
    for (const row of rows) {
      if (!selectedKeys.has(row.key)) {
        continue
      }
      if (isStageableStatusEntry(row.entry)) {
        stageableCount += 1
        appendPath(stageGroups, row.repository.path, row.entry.path)
      }
      const unstagePaths = getUnstageAllPaths([row.entry])
      if (unstagePaths.length > 0) {
        unstageableCount += 1
        for (const path of unstagePaths) {
          appendPath(unstageGroups, row.repository.path, path)
        }
      }
    }
    return { stageGroups, unstageGroups, stageableCount, unstageableCount }
  }, [rows, selectedKeys])

  const run = useCallback(
    async (groups: PathsByRepository, action: 'stage' | 'unstage'): Promise<void> => {
      if (groups.size === 0) {
        return
      }
      setIsExecuting(true)
      await runWithFinally(
        async () => {
          const errors: unknown[] = []
          for (const [repositoryPath, paths] of groups) {
            try {
              await indexPaths(repositoryPath, paths, action)
            } catch (error) {
              errors.push(error)
            }
          }
          // One toast for the whole batch: a per-repository toast storm hides the actionable error.
          if (errors.length > 0) {
            const [first] = errors
            toast.error(first instanceof Error ? first.message : String(first))
          }
        },
        () => setIsExecuting(false)
      )
    },
    [indexPaths]
  )

  const stageSelected = useCallback(() => {
    void run(stageGroups, 'stage')
  }, [run, stageGroups])
  const unstageSelected = useCallback(() => {
    void run(unstageGroups, 'unstage')
  }, [run, unstageGroups])

  return { stageableCount, unstageableCount, isExecuting, stageSelected, unstageSelected }
}
