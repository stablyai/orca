import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { BotGroup, BotGroupTurn } from '#shared/bots/groups/bot-group'
import { botGroupRoomTimeline } from '#shared/bots/groups/bot-group-room-order'
import {
  readBotGroupTranscript,
  type BotGroupTranscript
} from '#shared/bots/groups/bot-group-transcript'
import { callBotRpc } from '@/lib/bot-hosts'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { botErrorMessage } from '../core/bot-presentation'
import { groupRoomArtifacts, groupTurnArtifacts, type GroupArtifact } from './bot-group-artifacts'

type Page = { roomId: string; before?: number }
type Detail = { roomId: string; createdAt: number; turn: BotGroupTurn }
export type GroupArtifactHistory = {
  loading: boolean
  hasMore: boolean
  error: string | null
  files: GroupArtifact[]
}

const PAGES_PER_BATCH = 3
const TURNS_PER_BATCH = 12

/** One serial reader per open sheet and group revision. Only file references outlive a turn read. */
export function createGroupArtifactHistory(
  { hostId, id: groupId, revision }: BotGroup,
  roomId: string,
  before: number | undefined,
  signal: AbortSignal,
  publish: (state: GroupArtifactHistory) => void
) {
  const rooms = new Set<string>()
  let recent = new Set<string>()
  const started = new Set<string>()
  const older = new Map<string, number>(before ? [[roomId, before]] : [])
  const pending = new Map<string, Detail>()
  const settled = new Set<string>()
  const files = new Map<string, GroupArtifact[]>()
  const options = { signal, abortableLocal: true }
  const params = (id: string) => ({ groupId, threadId: id === groupId ? undefined : id })
  let reading = false
  let refreshPending = false
  let canReadTurns = true

  function update(loading: boolean, error: string | null = null) {
    if (!signal.aborted) {
      publish({
        files: [...files.values()].flat(),
        error,
        loading,
        hasMore: Boolean(recent.size || pending.size || older.size)
      })
    }
  }

  async function readPage(next: Page) {
    const page = await readBotGroupTranscript(
      (query) =>
        callBotRpc<BotGroupTranscript>(
          { hostId },
          'bots.groups.read',
          { ...params(next.roomId), ...query },
          options
        ),
      null,
      next.before,
      () => !signal.aborted
    )
    signal.throwIfAborted()
    const current = page.group.revision === revision
    const refresh = next.before === undefined && started.has(next.roomId)
    // A faster sibling read must not mix memberships before the open room changes revisions.
    if (refresh && !current) {
      return
    }
    const rows = botGroupRoomTimeline(page.messages, page.replies, page.hasEarlier)
    const key = (id: string) => JSON.stringify([next.roomId, id])
    const found = groupRoomArtifacts(groupId, next.roomId, rows)
    for (const [id, links] of Map.groupBy(found, (file) => key(file.messageId))) {
      if (!settled.has(id)) {
        files.set(id, current ? links : links.map((file) => ({ ...file, canPreview: false })))
      }
    }
    for (const message of rows.toReversed()) {
      if (message.groupId !== groupId || (message.threadId ?? groupId) !== next.roomId) {
        continue
      }
      for (const turn of message.turns) {
        const id = key(turn.operationId)
        if (
          !canReadTurns ||
          settled.has(id) ||
          turn.frozenItems ||
          turn.error !== undefined ||
          turn.openerKeepsTurn
        ) {
          continue
        }
        pending.set(id, {
          roomId: next.roomId,
          createdAt: message.createdAt,
          turn: current ? turn : { ...turn, revoked: true }
        })
      }
    }
    // A refreshed first page must not rewind the oldest page the reader has reached.
    if (refresh) {
      return
    }
    started.add(next.roomId)
    older.delete(next.roomId)
    const earlier = page.messages[0]?.sequence
    if (page.hasEarlier && earlier && earlier < (next.before ?? Infinity)) {
      older.set(next.roomId, earlier)
    }
  }

  async function readDetail(id: string, { roomId, createdAt, turn }: Detail) {
    const { items } = await callBotRpc<{ items: AgentJournalRenderItem[] }>(
      { hostId },
      'bots.groups.turnRows',
      { ...params(roomId), operationId: turn.operationId },
      options
    )
    signal.throwIfAborted()
    if (items.length) {
      files.set(id, groupTurnArtifacts(roomId, createdAt, turn, items))
    }
    if (turn.endedAt !== undefined) {
      settled.add(id)
    }
  }

  // A failed turn must not prevent reading the next one or paging back in other rooms.
  async function readDetails() {
    const attempts = Math.min(TURNS_PER_BATCH, pending.size)
    let error: string | null = null
    for (let index = 0; index < attempts && !signal.aborted; index++) {
      const entry = pending.entries().next().value
      if (!entry) {
        break
      }
      const [id, detail] = entry
      pending.delete(id)
      try {
        await readDetail(id, detail)
      } catch (reason) {
        if (reason instanceof RuntimeRpcCallError && reason.code === 'method_not_found') {
          canReadTurns = false
          pending.clear()
          break
        }
        pending.set(id, detail)
        error = botErrorMessage(reason)
      }
    }
    return error
  }

  async function readPages(includeOlder: boolean) {
    for (let count = 0; count < PAGES_PER_BATCH && !signal.aborted; count++) {
      const room = recent.values().next().value
      const first = older.entries().next().value
      if (room) {
        recent.delete(room)
        try {
          await readPage({ roomId: room })
        } catch (error) {
          recent.add(room)
          throw error
        }
      } else if (includeOlder && first) {
        await readPage({ roomId: first[0], before: first[1] })
      } else {
        break
      }
      update(true)
    }
  }

  async function load(includeOlder = false) {
    if (reading || signal.aborted) {
      refreshPending = true
      return
    }
    reading = true
    refreshPending = false
    update(true)
    try {
      await readPages(includeOlder)
      update(false, await readDetails())
    } catch (error) {
      update(false, botErrorMessage(error))
    } finally {
      reading = false
      if (refreshPending && recent.size && !signal.aborted) {
        void load()
      }
    }
  }
  return {
    addRooms(group: BotGroup, initial = false) {
      const added: string[] = []
      for (const id of [group.id, ...(group.threads ?? []).map((thread) => thread.id)]) {
        if (id !== roomId && !rooms.has(id)) {
          rooms.add(id)
          added.push(id)
        }
      }
      if (added.length || initial) {
        recent = new Set([...added, ...recent])
        void load()
      }
    },
    refresh() {
      for (const id of rooms) {
        recent.add(id)
      }
      if (rooms.size) {
        void load()
      }
    },
    loadMore() {
      void load(true)
    }
  }
}
