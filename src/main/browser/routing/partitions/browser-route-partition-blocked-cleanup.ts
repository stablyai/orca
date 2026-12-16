import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { currentBrowserRoutePartitionBindingFilePath } from './browser-route-partition-binding-runtime'
import { isBrowserRoutePartition } from './browser-route-identity'
import {
  blockRoutePartitionUntilWiped,
  releaseWipedRoutePartition,
  setRouteCleanupUnknown
} from './browser-route-partition-retirement-gate'

function cleanupDirectory(): string {
  return join(
    dirname(currentBrowserRoutePartitionBindingFilePath()),
    'browser-route-pending-cleanup'
  )
}

function marker(partition: string): string {
  if (!isBrowserRoutePartition(partition)) {
    throw new Error('browser_route_partition_identity_invalid')
  }
  return join(cleanupDirectory(), partition.slice('persist:'.length))
}

export async function deferRoutePartitionCleanup(partition: string): Promise<void> {
  blockRoutePartitionUntilWiped(partition)
  await mkdir(cleanupDirectory(), { recursive: true })
  await writeFile(marker(partition), '')
}

export async function completeRoutePartitionCleanup(partition: string): Promise<void> {
  await rm(marker(partition), { force: true })
  releaseWipedRoutePartition(partition)
}

export async function pendingRoutePartitionCleanup(): Promise<string[]> {
  // A failed read leaves every route fenced because the affected jars are unknown.
  setRouteCleanupUnknown(true)
  const entries = await readdir(cleanupDirectory()).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      return []
    }
    throw error
  })
  const partitions = entries.map((name) => `persist:${name}`).filter(isBrowserRoutePartition)
  for (const partition of partitions) {
    blockRoutePartitionUntilWiped(partition)
  }
  setRouteCleanupUnknown(false)
  return partitions
}
