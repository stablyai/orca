import { isSwarmRoleWorker } from '../../../../../src/shared/antigravity-swarm/antigravity-swarm-channels'
import type {
  AntigravitySwarmMemberTranscriptResult,
  AntigravitySwarmMessagesResult,
  SwarmBoardMessage,
  SwarmDelta,
  SwarmMember,
  SwarmSnapshot,
  SwarmTarget
} from '../../../../../src/shared/antigravity-swarm/antigravity-swarm-types'

export type SwarmBoardTab = 'overview' | 'board' | 'members' | 'graph'

export type UseSwarmBoardStateOptions = {
  target: SwarmTarget | null
  enabled?: boolean
}

export type UseSwarmBoardStateResult = {
  snapshot: SwarmSnapshot | null
  hasSwarm: boolean
  isLoading: boolean
  error: string | null
  hasMoreMessages: boolean
  isLoadingMoreMessages: boolean
  loadOlderMessages: (fromSeq?: number) => Promise<void>
  refresh: () => Promise<void>
  loadMemberTranscript: (
    memberName: string,
    beforeStep?: number
  ) => Promise<AntigravitySwarmMemberTranscriptResult>
  loadFrameDataUrl: (framePath: string) => Promise<string | null>
}

export type SwarmStatusStripProps = {
  snapshot: SwarmSnapshot
  onOpenBoard: (initialTab?: SwarmBoardTab) => void
  onSelectMember?: (memberName: string, conversationId: string) => void
}

export type SwarmBoardSheetProps = {
  open: boolean
  onClose: () => void
  target: SwarmTarget
  state: UseSwarmBoardStateResult
  initialTab?: SwarmBoardTab
  initialMemberName?: string | null
  onInsertMention?: (mentionText: string) => void
  onOpenSubagentTranscript?: (memberName: string, conversationId: string) => boolean
  onOpenWorkspacePath?: (workspacePath: string) => void
}

export function isMobileCoordinator(member: Pick<SwarmMember, 'name' | 'role'>): boolean {
  return member.role === 'coordinator' || member.name === 'coordinator'
}

export function isMobileRoleWorker(
  member: Pick<SwarmMember, 'name' | 'role' | 'roleWorker'>
): boolean {
  if (isMobileCoordinator(member)) {
    return false
  }
  return member.roleWorker || isSwarmRoleWorker(member.name, member)
}

export function sortMobileSwarmMembers(members: readonly SwarmMember[]): SwarmMember[] {
  const tier = (member: SwarmMember): number => {
    if (isMobileCoordinator(member)) {
      return 0
    }
    if (isMobileRoleWorker(member)) {
      return 1
    }
    return 2
  }
  const weight = (status: SwarmMember['status']): number => {
    if (status === 'working') {
      return 0
    }
    if (status === 'waiting') {
      return 1
    }
    if (status === 'stopped') {
      return 2
    }
    return 3
  }
  return [...members].sort((a, b) => {
    const tDiff = tier(a) - tier(b)
    if (tDiff !== 0) {
      return tDiff
    }
    const wDiff = weight(a.status) - weight(b.status)
    if (wDiff !== 0) {
      return wDiff
    }
    return a.name.localeCompare(b.name)
  })
}

export function summarizeMobileSwarmCounts(snapshot: SwarmSnapshot): {
  active: number
  waiting: number
  killed: number
  totalWorkers: number
  unread: number
} {
  let active = 0
  let waiting = 0
  let killed = 0
  let totalWorkers = 0
  let unread = 0

  for (const member of snapshot.members) {
    if (isMobileCoordinator(member)) {
      unread = Math.max(unread, member.unread)
      continue
    }
    if (isMobileRoleWorker(member)) {
      continue
    }
    totalWorkers += 1
    if (member.status === 'working') {
      active += 1
    } else if (member.status === 'waiting') {
      waiting += 1
    } else if (member.status === 'killed') {
      killed += 1
    }
  }
  return { active, waiting, killed, totalWorkers, unread }
}

export function applyMobileSwarmDelta(prev: SwarmSnapshot, delta: SwarmDelta): SwarmSnapshot {
  const bySeq = new Map<number, SwarmBoardMessage>()
  for (const msg of prev.messages) {
    bySeq.set(msg.seq, msg)
  }
  for (const msg of delta.messages) {
    bySeq.set(msg.seq, msg)
  }
  const merged = Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq)
  return {
    ...prev,
    etag: delta.etag,
    rosterKey: delta.rosterKey,
    head: delta.head,
    members: delta.members,
    messages: merged,
    messagesOffset: Math.max(0, delta.totalMessages - merged.length),
    totalMessages: delta.totalMessages,
    nonControlCount: delta.nonControlCount,
    edges: delta.edges,
    narrator: delta.narrator,
    narratorState: delta.narratorState,
    view: delta.view,
    viewError: delta.viewError,
    viewMtime: delta.viewMtime,
    plan: delta.plan,
    frames: delta.frames,
    systemAttention: delta.systemAttention
  }
}

export function prependMobileEarlierMessages(
  prev: SwarmSnapshot,
  result: Extract<AntigravitySwarmMessagesResult, { ok: true }>
): SwarmSnapshot {
  if (!result.messages || result.messages.length === 0) {
    return { ...prev, messagesOffset: result.offset ?? 0 }
  }
  const bySeq = new Map<number, SwarmBoardMessage>()
  for (const msg of result.messages) {
    bySeq.set(msg.seq, msg)
  }
  for (const msg of prev.messages) {
    bySeq.set(msg.seq, msg)
  }
  const merged = Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq)
  const totalMessages = result.totalMessages ?? prev.totalMessages
  return {
    ...prev,
    messages: merged,
    messagesOffset:
      result.offset !== undefined
        ? Math.min(prev.messagesOffset, result.offset)
        : Math.max(0, totalMessages - merged.length),
    totalMessages
  }
}

export function stripMobileSwarmMemberPrefix(member: string, text: string): string {
  const trimmed = text.trim()
  if (!member || !trimmed) {
    return trimmed
  }
  if (trimmed.toLowerCase().startsWith(`${member.toLowerCase()}:`)) {
    return trimmed.slice(member.length + 1).trimStart()
  }
  return trimmed
}

export function formatMobileShortTime(ts: number | null, fallbackTime: string): string {
  if (typeof ts === 'number' && Number.isFinite(ts)) {
    const d = new Date(ts)
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  }
  return fallbackTime.length >= 16 ? fallbackTime.slice(11, 16) : fallbackTime
}
