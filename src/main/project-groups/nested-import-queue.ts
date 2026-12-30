import { resolve } from 'node:path'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { runProjectAdd } from '../persistence/tracking-repos/project-add-claims'

// A hung import stops holding up its folder after this long.
export const NESTED_IMPORT_HOLD_MS = 10 * 60_000

const folderQueues = new Map<string, Promise<void>>()

/** Imports of one folder follow each other, so that the next finds the group the first one created. */
export async function runNestedImportInTurn<T>(
  { parentPath, connectionId }: { parentPath: string; connectionId?: string },
  runImport: () => Promise<T>
): Promise<T> {
  const path = normalizeRuntimePathForComparison(resolve(parentPath))
  const folder = connectionId ? `${connectionId}\0${path}` : path
  const { running } = await runKeyedSerializedOperation(folderQueues, folder, async () => {
    const running = runImport()
    await runProjectAdd(() => withTimeout<unknown>(running, NESTED_IMPORT_HOLD_MS, undefined))
    return { running }
  })
  return running
}
