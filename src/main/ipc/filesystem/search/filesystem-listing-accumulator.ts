import {
  FileInventoryCapacityError,
  type FileInventoryBudget
} from '../../../../shared/file-listing/file-inventory-budget'
import { serializedQuickOpenPathBytes } from '../../../../shared/quick-open/quick-open-transport-budget'
import type { createListingNameMatcher } from './filesystem-listing-filenames'

/** Collects listing paths under the caller's filters and the `maxResults` / serialized-byte / inventory budgets. */
export function createListingAccumulator(options: {
  includePath: (relPath: string) => boolean
  nameMatcher: ReturnType<typeof createListingNameMatcher>
  maxResults?: number
  maxSerializedBytes?: number
  inventoryBudget: FileInventoryBudget | null
}) {
  const { includePath, nameMatcher, maxResults, maxSerializedBytes, inventoryBudget } = options
  const files = new Set<string>()
  let serializedBytes = 2
  let capacityError: Error | undefined
  return {
    files,
    /** Set once the inventory budget rejected a path; the listing must fail with it. */
    capacityError: (): Error | undefined => capacityError,
    hasBudgetLeft: (): boolean =>
      (maxResults === undefined || files.size < maxResults) &&
      (maxSerializedBytes === undefined || serializedBytes < maxSerializedBytes),
    /** Returns true once a budget is full, so the caller stops reading. */
    add(relPath: string, chunkIsLowercase = false, chunkIsComposed = false): boolean {
      if (
        !includePath(relPath) ||
        nameMatcher?.matches(relPath, chunkIsLowercase, chunkIsComposed) === false
      ) {
        return false
      }
      if (files.has(relPath)) {
        return false
      }
      if (maxResults !== undefined && files.size >= maxResults) {
        return true
      }
      if (maxSerializedBytes !== undefined) {
        const nextBytes = serializedQuickOpenPathBytes(relPath) + (files.size === 0 ? 0 : 1)
        if (serializedBytes + nextBytes > maxSerializedBytes) {
          return true
        }
        serializedBytes += nextBytes
      }
      try {
        inventoryBudget?.record(relPath)
      } catch (error) {
        files.clear()
        capacityError = error instanceof Error ? error : new FileInventoryCapacityError()
        return true
      }
      files.add(relPath)
      return maxResults !== undefined && files.size >= maxResults
    }
  }
}
