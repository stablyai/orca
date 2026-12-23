import { File as FsFile, Paths } from 'expo-file-system'
import { Platform } from 'react-native'
import {
  clearSharedPayloads,
  getResolvedSharedPayloadsAsync,
  getSharedPayloads
} from 'expo-sharing'
import {
  incomingShareNeedsFileCopies,
  normalizeIncomingShare,
  offerIncomingShare,
  type IncomingShareFile,
  type IncomingSharePayload
} from './incoming-share'

function sameShare(
  left: readonly IncomingSharePayload[],
  right: readonly IncomingSharePayload[]
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (payload, index) =>
        payload.value === right[index]?.value && payload.shareType === right[index]?.shareType
    )
  )
}

// clearSharedPayloads() also deletes expo-sharing's copies, so move each one out of its folder first.
// ponytail: a cancelled share's copies stay in the cache for the OS to reclaim.
function keepSharedCopy(file: IncomingShareFile): IncomingShareFile {
  const kept = new FsFile(
    Paths.cache,
    `orca-share-${Date.now()}-${Math.random().toString(36).slice(2)}`
  )
  try {
    new FsFile(file.uri).moveSync(kept)
    return { ...file, uri: kept.uri }
  } catch {
    // The sender never let the copy be made; staging skips a missing file and says so.
    return file
  }
}

async function readNativeShare(): Promise<boolean> {
  for (;;) {
    const raw: readonly IncomingSharePayload[] = getSharedPayloads()
    if (raw.length === 0) {
      return false
    }
    // Copy streams while the sender's URI grant is live; on failure the raw content:// URIs may still read.
    const payloads = incomingShareNeedsFileCopies(raw)
      ? await getResolvedSharedPayloadsAsync().catch(() => raw)
      : raw
    // A newer share can replace the intent while this one resolves; read that one rather than clear it unread.
    if (!sameShare(getSharedPayloads(), raw) || !sameShare(payloads, raw)) {
      continue
    }
    const read = normalizeIncomingShare(payloads)
    // Raw payloads name the sender's own files, which are not ours to move.
    const share =
      read && payloads !== raw ? { ...read, files: read.files.map(keepSharedCopy) } : read
    // expo-sharing keeps the intent until cleared; clearing makes every share read once.
    clearSharedPayloads()
    if (!share) {
      return false
    }
    offerIncomingShare(share)
    return true
  }
}

// Whether an unread share is waiting now, before the async read that clears it.
export function hasUnreadNativeShare(): boolean {
  try {
    return Platform.OS === 'android' && getSharedPayloads().length > 0
  } catch {
    return false
  }
}

// Linking, mount and foreground can all ask at once; reads run in turn so none clears another's intent.
let lastRead: Promise<boolean> = Promise.resolve(false)

// Resolves true when this call found a new share waiting for the user to pick its destination.
export function receiveIncomingShare(): Promise<boolean> {
  // ponytail: Android only; an iOS share extension needs expo-sharing's ios config and an app group.
  if (Platform.OS !== 'android') {
    return Promise.resolve(false)
  }
  lastRead = lastRead.then(readNativeShare).catch(() => false)
  return lastRead
}
