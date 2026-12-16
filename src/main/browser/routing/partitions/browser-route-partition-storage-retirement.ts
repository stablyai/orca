import type { BrowserRoutePartitionStorageClear } from './browser-route-partition-storage-runtime'

export type BrowserRoutePartitionStorageRetirement = {
  environmentId: string
  whenClientHostClosed: Promise<unknown>
  clearStorage(environmentId: string): Promise<BrowserRoutePartitionStorageClear>
  onError?(error: unknown): void
}

// Live partitions are retried on last release or at startup.
export async function retireBrowserRoutePartitionStorageForEnvironment(
  options: BrowserRoutePartitionStorageRetirement
): Promise<string[]> {
  // Fence the captured scope now. A deferred host handler may never settle.
  void options.whenClientHostClosed.catch((error) => options.onError?.(error))
  return (await options.clearStorage(options.environmentId)).clearedPartitions
}
