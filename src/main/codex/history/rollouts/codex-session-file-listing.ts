import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { openDirectory } from '../../../../shared/open-directory'

export type CodexSessionBridgeIncrementalOptions = {
  /** Directory entries to process before yielding back to the event loop. */
  includeSymlinks?: boolean
  batchSize?: number
  /** Delay after each processed batch; zero still yields on a timer turn. */
  yieldMs?: number
}

const INCREMENTAL_BRIDGE_BATCH_SIZE = 64
const INCREMENTAL_BRIDGE_YIELD_MS = 10

export function isCodexSessionRolloutFileName(fileName: string): boolean {
  return fileName.endsWith('.jsonl') || fileName.endsWith('.jsonl.zst')
}

/** Yield between batches so large histories cannot monopolize startup. */
export async function* listCodexSessionRolloutFilesIncrementally(
  rootPath: string,
  options: CodexSessionBridgeIncrementalOptions,
  onDirectoryError?: (directoryPath: string, error: unknown) => void | Promise<void>
): AsyncGenerator<string> {
  const batchSize = Math.max(1, options.batchSize ?? INCREMENTAL_BRIDGE_BATCH_SIZE)
  const yieldMs = Math.max(0, options.yieldMs ?? INCREMENTAL_BRIDGE_YIELD_MS)
  const pendingDirectories = [rootPath]
  let entriesSinceYield = 0

  while (pendingDirectories.length > 0) {
    const currentDirectory = pendingDirectories.pop()
    if (!currentDirectory) {
      continue
    }
    try {
      const directory = await openDirectory(currentDirectory)
      for await (const entry of directory) {
        const childPath = join(currentDirectory, entry.name)
        if (entry.isDirectory()) {
          pendingDirectories.push(childPath)
        } else if (
          (entry.isFile() || (options.includeSymlinks && entry.isSymbolicLink())) &&
          isCodexSessionRolloutFileName(entry.name)
        ) {
          yield childPath
        }
        entriesSinceYield += 1
        if (entriesSinceYield >= batchSize) {
          entriesSinceYield = 0
          await delayIncrementalBridge(yieldMs)
        }
      }
    } catch (error) {
      await onDirectoryError?.(currentDirectory, error)
      warnUnlessAbsent(error)
    }
  }
}

// Day folders exist only for days with sessions, so absence is an empty listing, not a failure.
function warnUnlessAbsent(error: unknown): void {
  if (!isDefinitiveAbsence(error)) {
    console.warn('[codex-session-bridge] Failed to list system Codex sessions:', error)
  }
}

function delayIncrementalBridge(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}
