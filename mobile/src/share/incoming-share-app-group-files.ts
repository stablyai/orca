import { Directory, File as FsFile, Paths } from 'expo-file-system'
import { isSharedStream, takeIncomingShare, type IncomingSharePayload } from './incoming-share'

// A share is read within minutes; older staged copies belong to shares already sent or dropped.
const STALE_STAGED_SHARE_MS = 60 * 60 * 1000

function stagedSharesRoot(): Directory {
  return new Directory(Paths.cache, 'incoming-share')
}

function removeStaleStagedShares(root: Directory, now: number): void {
  if (!root.exists) {
    return
  }
  for (const entry of root.list()) {
    // Directory names start with their creation time (see stageFile).
    const createdAt = Number.parseInt(entry.name, 10)
    if (entry instanceof Directory && now - createdAt > STALE_STAGED_SHARE_MS) {
      entry.delete()
    }
  }
}

function stageFile(
  root: Directory,
  stamp: number,
  payload: IncomingSharePayload,
  index: number
): IncomingSharePayload {
  const source = new FsFile(payload.contentUri || payload.value || '')
  if (!source.exists) {
    return payload
  }
  const directory = new Directory(root, `${stamp}-${index}`)
  directory.create({ intermediates: true, idempotent: true })
  const name = payload.originalName?.trim() || source.name
  const target = new FsFile(directory, name.replace(/[/\\]/g, '_'))
  // Synchronous: clearSharedPayloads deletes the app group copy right after, so an async move loses it.
  source.moveSync(target)
  return { ...payload, value: target.uri, contentUri: target.uri }
}

// iOS share extensions write into the app group; clearSharedPayloads may delete those files, so
// move them into the app's own cache before clearing. A file that cannot move keeps its URI.
export function moveSharedFilesOutOfAppGroup(
  payloads: readonly IncomingSharePayload[]
): IncomingSharePayload[] {
  const root = stagedSharesRoot()
  const stamp = Date.now()
  try {
    removeStaleStagedShares(root, stamp)
  } catch {}
  return payloads.map((payload, index) => {
    if (!isSharedStream(payload)) {
      return payload
    }
    try {
      return stageFile(root, stamp, payload, index)
    } catch {
      return payload
    }
  })
}

/** Drops the pending share and the copies staged for it; no chat will read them. */
export function dropIncomingShare(): void {
  const share = takeIncomingShare()
  if (!share) {
    return
  }
  const root = `${stagedSharesRoot().uri.replace(/\/$/, '')}/`
  for (const file of share.files) {
    try {
      const folder = new FsFile(file.uri).parentDirectory
      if (folder.uri.startsWith(root)) {
        folder.delete()
      }
    } catch {}
  }
}
