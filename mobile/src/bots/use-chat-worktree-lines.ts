// A chat's workspace lines for the Chats tab: the ids its host grouped under the chat
// (`workspaceChats`), each read once for its display name and branch; a record the host
// can't answer falls back to the id's folder name, so the line still says where it is.
import { useEffect, useState } from 'react'
import { worktreeFolderName } from '../../../src/shared/bots/bot-activity-handed-agents'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { sessionWorktreeRecordRead } from '../worktree/catalog/session-worktree-record-operations'
import { getLiveWorktreeDisplayName } from '../worktree/row-presentation/worktree-display-name'

export type ChatWorktreeLine = {
  /** The worktree's display name, or its folder name until the host's record lands. */
  name: string
  /** The checked-out branch without refs/heads/; null until the record arrives. */
  branch: string | null
}

const EMPTY: ReadonlyMap<string, ChatWorktreeLine> = new Map()

/** Each chat's grouped workspaces, in the record's id order; chats with none stay out. */
export function chatWorktreeIdsByChat(
  workspaceChats: Readonly<Record<string, string>>
): ReadonlyMap<string, string[]> {
  const byChat = new Map<string, string[]>()
  for (const [worktreeId, chatId] of Object.entries(workspaceChats)) {
    const ids = byChat.get(chatId)
    if (ids) {
      ids.push(worktreeId)
    } else {
      byChat.set(chatId, [worktreeId])
    }
  }
  return byChat
}

/** Reads each id's record once; misses keep the folder-name seed, so a line never disappears. */
export function useChatWorktreeLines(
  client: RpcClient | null,
  worktreeIds: readonly string[]
): ReadonlyMap<string, ChatWorktreeLine> {
  const key = [...worktreeIds].sort().join('\u0000')
  const [lines, setLines] = useState<ReadonlyMap<string, ChatWorktreeLine>>(EMPTY)
  useEffect(() => {
    if (!client || key === '') {
      setLines(EMPTY)
      return
    }
    let stale = false
    const ids = key.split('\u0000')
    const seeded = new Map<string, ChatWorktreeLine>()
    for (const id of ids) {
      seeded.set(id, { name: worktreeFolderName(id), branch: null })
    }
    setLines(seeded)
    void Promise.all(
      ids.map(async (id) => {
        try {
          const response = await sessionWorktreeRecordRead.request(client, {
            worktree: `id:${id}`
          })
          const accepted = sessionWorktreeRecordRead.interpret(response)
          const worktree = accepted.accepted ? accepted.value : null
          if (stale || !worktree) {
            return null
          }
          const name = getLiveWorktreeDisplayName([worktree], id)
          const branch = worktree.branch?.replace(/^refs\/heads\//, '') || null
          return { id, name: name || worktreeFolderName(id), branch }
        } catch {
          return null
        }
      })
    ).then((results) => {
      if (stale) {
        return
      }
      const next = new Map(seeded)
      for (const result of results) {
        if (result) {
          next.set(result.id, { name: result.name, branch: result.branch })
        }
      }
      setLines(next)
    })
    return () => {
      stale = true
    }
  }, [client, key])
  return key === '' ? EMPTY : lines
}
