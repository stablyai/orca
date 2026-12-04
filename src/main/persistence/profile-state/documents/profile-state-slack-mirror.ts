import { isRecord } from './profile-state-document-validation'

export const SLACK_MIRROR_WRITE_PREFIX = 'slack-mirror:'
export const CLEAR_SLACK_MIRROR_WRITES_SQL = `DELETE FROM profile_state_meta WHERE key GLOB '${SLACK_MIRROR_WRITE_PREFIX}*';`

export type ProfileSlackMirrorWrite = {
  folderId: string
  externalId: string
  sessionId: string
  botId: string
  firstKey: string
  previousKey: string
  payload: string
}

type SlackMirrorCheckpoint = Omit<ProfileSlackMirrorWrite, 'payload'> & {
  folderRevision: number
  payload: Record<string, unknown>
}

export function readProfileSlackMirrorWrites(row: unknown): SlackMirrorCheckpoint[] {
  if (!isRecord(row) || typeof row.mirror_writes !== 'string' || typeof row.revision !== 'number') {
    return []
  }
  const revision = row.revision
  const writes: unknown[] = JSON.parse(row.mirror_writes)
  return writes.filter(
    (write): write is SlackMirrorCheckpoint =>
      isRecord(write) &&
      typeof write.folderId === 'string' &&
      typeof write.externalId === 'string' &&
      typeof write.sessionId === 'string' &&
      typeof write.botId === 'string' &&
      typeof write.firstKey === 'string' &&
      typeof write.previousKey === 'string' &&
      typeof write.folderRevision === 'number' &&
      write.folderRevision <= revision &&
      isRecord(write.payload)
  )
}

function threadKey(externalId: unknown, sessionId: unknown, botId: unknown): string {
  return JSON.stringify([externalId, sessionId, botId])
}

export function recoverProfileSlackMirrors(
  rows: readonly SlackMirrorCheckpoint[],
  folderRevision: number,
  folders: unknown
): boolean {
  if (!Array.isArray(folders) || !rows.length) {
    return false
  }
  const byFolder = new Map<string, Map<string, SlackMirrorCheckpoint[]>>()
  for (const row of rows) {
    const links = byFolder.get(row.folderId) ?? new Map<string, SlackMirrorCheckpoint[]>()
    const key = threadKey(row.externalId, row.sessionId, row.botId)
    const writes = links.get(key) ?? []
    writes.push(row)
    links.set(key, writes)
    byFolder.set(row.folderId, links)
  }
  let restored = false
  const folderRows: unknown[] = folders
  for (const folder of folderRows) {
    if (!isRecord(folder) || typeof folder.id !== 'string') {
      continue
    }
    const byThread = byFolder.get(folder.id)
    if (!byThread) {
      continue
    }
    const currentLinks: unknown[] = Array.isArray(folder.externalConversations)
      ? folder.externalConversations
      : []
    const nextLinks = currentLinks.map((link) => {
      if (!isRecord(link) || link.source !== 'slack' || !isRecord(link.bot)) {
        return link
      }
      const key = threadKey(link.externalId, link.sessionId, link.bot.botId)
      const writes = byThread.get(key)
      if (!writes) {
        return link
      }
      byThread.delete(key)
      const last = writes.at(-1)!
      const snapshot = last.payload
      if (last.folderRevision === folderRevision && isRecord(snapshot.link)) {
        restored = true
        return {
          ...link,
          mirrorPosts: snapshot.link.mirrorPosts,
          mirrorHeld: snapshot.link.mirrorHeld
        }
      }
      let recovered = link
      for (const { payload, firstKey, previousKey } of writes) {
        recovered = recoverReplacementAfterLegacyWrite(recovered, payload, firstKey, previousKey)
      }
      restored ||= recovered !== link
      return recovered
    })
    for (const writes of byThread.values()) {
      const last = writes.at(-1)!
      const snapshot = last.payload
      if (
        last.folderRevision === folderRevision &&
        isRecord(snapshot.link) &&
        !currentLinks.some(
          (entry) =>
            isRecord(entry) &&
            (entry.externalId === last.externalId || entry.sessionId === last.sessionId)
        )
      ) {
        nextLinks.push(snapshot.link)
        restored = true
      }
    }
    folder.externalConversations = nextLinks
  }
  return restored
}

/** An older writer can save another folder after we delete A and reserve B. Advance only the post
 *  whose old cloud key it still holds. A removed post stays removed. */
function recoverReplacementAfterLegacyWrite(
  link: Record<string, unknown>,
  checkpoint: Record<string, unknown>,
  firstKey: string,
  previousKey: string
): Record<string, unknown> {
  const { postKey, link: saved } = checkpoint
  if (
    !isRecord(link.mirrorPosts) ||
    !isRecord(saved) ||
    !isRecord(saved.mirrorPosts) ||
    typeof postKey !== 'string' ||
    previousKey === postKey ||
    Object.hasOwn(link.mirrorPosts, postKey) ||
    (!Object.hasOwn(link.mirrorPosts, previousKey) && !Object.hasOwn(link.mirrorPosts, firstKey))
  ) {
    return link
  }
  const next = saved.mirrorPosts[postKey]
  if (!isRecord(next)) {
    return link
  }
  const mirrorPosts = { ...link.mirrorPosts, [postKey]: next }
  delete mirrorPosts[previousKey]
  delete mirrorPosts[firstKey]
  const held: unknown[] = Array.isArray(link.mirrorHeld) ? link.mirrorHeld : []
  return {
    ...link,
    mirrorPosts,
    mirrorHeld: held.map((entry) => {
      if (!isRecord(entry) || !Array.isArray(entry.waiting)) {
        return entry
      }
      const waiting: unknown[] = entry.waiting
      return {
        ...entry,
        waiting: waiting.map((key) => (key === previousKey || key === firstKey ? postKey : key))
      }
    })
  }
}
