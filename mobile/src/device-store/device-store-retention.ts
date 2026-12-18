import type { GenerationFileSystem } from '../mobile-web-shell/generations/generation-store-file-system'
import {
  canReserveOutcome,
  forgetIndexedFile,
  recordIndexedFile,
  type RootIndex
} from './device-store-eviction'
import {
  type DeviceStoreRoots,
  type DeviceStoreRow,
  hostDirectoryUri,
  RETAINED_DRAFT_SUFFIX,
  writeDeviceStoreRow
} from './device-store-files'
import { isStoredOutcome } from './device-store-outcomes'

type StoreRead = { value: string; bytes: number; legacy?: boolean } | null

// Compare against the file actually read. Only a successful non-null write changes its location.
export function indexStoreRead(index: RootIndex, row: DeviceStoreRow, read: StoreRead) {
  const uri = row.legacyUri && read?.legacy ? row.legacyUri : row.uri
  if (read?.legacy) {
    forgetIndexedFile(index, row.uri)
  } else if (!read && row.legacyUri) {
    forgetIndexedFile(index, row.legacyUri)
  }
  if (read) {
    const pending = index.entries.get(uri)?.retainFor
    recordIndexedFile(index, uri, read.bytes, Date.now())
    // A conditional write may stop at the comparison without changing the warning.
    if (pending && read.legacy && isStoredOutcome(read.value)) {
      index.entries.get(uri)!.retainFor = pending
    }
  } else {
    forgetIndexedFile(index, uri)
  }
  return uri
}

// Run in store order so the next row in a batch sees the space this one spent.
export async function retainStoreRead(
  fs: GenerationFileSystem,
  index: RootIndex,
  hostUri: string,
  row: DeviceStoreRow,
  read: StoreRead
) {
  const uri = indexStoreRead(index, row, read)
  if (!read?.legacy || !isStoredOutcome(read.value)) {
    return
  }
  const entry = index.entries.get(uri)!
  if (!index.complete || !index.exact) {
    // The entry is replaced on every write or removal, invalidating deferred promotions.
    entry.retainFor = hostUri
    return
  }
  await promote(fs, index, uri, hostUri, entry.bytes)
}

async function promote(
  fs: GenerationFileSystem,
  index: RootIndex,
  uri: string,
  hostUri: string,
  bytes: number
) {
  const target = uri + RETAINED_DRAFT_SUFFIX
  if (index.entries.has(target) || !canReserveOutcome(index, hostUri, bytes)) {
    return
  }
  try {
    await fs.moveFile(uri, target)
  } catch {
    // The move may have committed before the error. Reserve its share until the next read.
    recordIndexedFile(index, target, bytes, Date.now())
    return
  }
  forgetIndexedFile(index, uri)
  recordIndexedFile(index, target, bytes, Date.now())
}

export async function finishStoreRetention(
  fs: GenerationFileSystem,
  index: RootIndex,
  enqueue: (run: () => Promise<void>) => Promise<void>
) {
  if (!index.complete || !index.exact) {
    return
  }
  for (const [uri, entry] of index.entries) {
    const hostUri = entry.retainFor
    if (hostUri) {
      await enqueue(async () => {
        const current = index.entries.get(uri)
        if (current?.retainFor === hostUri) {
          delete current.retainFor
          await promote(fs, index, uri, hostUri, current.bytes)
        }
      })
    }
  }
}

export async function writeIndexedStoreRow(
  fs: GenerationFileSystem,
  roots: DeviceStoreRoots,
  index: RootIndex,
  row: DeviceStoreRow,
  bytes: Uint8Array | null,
  sourceUri = row.uri
) {
  if (row.legacyUri && bytes) {
    const hostUri = hostDirectoryUri(roots, row.table, row.hostId)
    const replacing = sourceUri === row.uri ? row.uri : undefined
    if (!canReserveOutcome(index, hostUri, bytes.byteLength, replacing)) {
      return false
    }
    // A failed move can leave either file recoverable. Keep the larger charge until the next read.
    const prior = index.entries.get(row.uri)?.bytes ?? 0
    recordIndexedFile(index, row.uri, Math.max(bytes.byteLength, prior), Date.now())
  }
  await writeDeviceStoreRow(fs, row, bytes, sourceUri)
  forgetIndexedFile(index, sourceUri)
  if (bytes) {
    recordIndexedFile(index, row.uri, bytes.byteLength, Date.now())
  }
  return true
}
