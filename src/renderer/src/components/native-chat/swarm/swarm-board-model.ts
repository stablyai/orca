import {
  isSwarmRoleWorker,
  swarmRoleOf
} from '../../../../../shared/antigravity-swarm/antigravity-swarm-channels'
import type {
  AntigravitySwarmMessagesResult,
  SwarmBoardMessage,
  SwarmDelta,
  SwarmGraphEdge,
  SwarmMember,
  SwarmSnapshot
} from '../../../../../shared/antigravity-swarm/antigravity-swarm-types'

export type SwarmBoardTab = 'overview' | 'board' | 'members' | 'graph'

export type SwarmMemberCounts = {
  active: number
  waiting: number
  stopped: number
  killed: number
  totalWorkers: number
  roleWorkers: number
  unread: number
}

export type SwarmGraphNodeLayout = {
  name: string
  role: string
  status: SwarmMember['status']
  x: number
  y: number
  isCoordinator: boolean
  inbound: number
  outbound: number
}

const SEQ_REF_RE = /(?:^|[\s([,])#(\d{1,6})\b/g

export function isCoordinatorMember(member: Pick<SwarmMember, 'name' | 'role'>): boolean {
  return member.role === 'coordinator' || member.name === 'coordinator'
}

export function isRoleWorkerMember(
  member: Pick<SwarmMember, 'name' | 'role' | 'roleWorker'>
): boolean {
  if (isCoordinatorMember(member)) {
    return false
  }
  return member.roleWorker || isSwarmRoleWorker(member.name, member)
}

export function memberTierOrder(member: SwarmMember): number {
  if (isCoordinatorMember(member)) {
    return 0
  }
  if (isRoleWorkerMember(member)) {
    return 1
  }
  return 2
}

/** Order: Coordinator -> Role workers (monitor/narrator) -> Task workers (live first, then alphabetical). */
export function sortSwarmMembers(members: readonly SwarmMember[]): SwarmMember[] {
  return [...members].sort((a, b) => {
    const tierDiff = memberTierOrder(a) - memberTierOrder(b)
    if (tierDiff !== 0) {
      return tierDiff
    }
    const statusWeight = (status: SwarmMember['status']): number => {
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
    const stateDiff = statusWeight(a.status) - statusWeight(b.status)
    if (stateDiff !== 0) {
      return stateDiff
    }
    return a.name.localeCompare(b.name)
  })
}

export function summarizeSwarmCounts(snapshot: SwarmSnapshot): SwarmMemberCounts {
  let active = 0
  let waiting = 0
  let stopped = 0
  let killed = 0
  let totalWorkers = 0
  let roleWorkers = 0
  let unread = 0

  for (const member of snapshot.members) {
    if (isCoordinatorMember(member)) {
      unread = Math.max(unread, member.unread)
      continue
    }
    if (isRoleWorkerMember(member)) {
      roleWorkers += 1
      continue
    }
    totalWorkers += 1
    if (member.status === 'working') {
      active += 1
    } else if (member.status === 'waiting') {
      waiting += 1
    } else if (member.status === 'stopped') {
      stopped += 1
    } else {
      killed += 1
    }
  }

  return { active, waiting, stopped, killed, totalWorkers, roleWorkers, unread }
}

export function applySwarmDelta(prev: SwarmSnapshot, delta: SwarmDelta): SwarmSnapshot {
  const bySeq = new Map<number, SwarmBoardMessage>()
  for (const msg of prev.messages) {
    bySeq.set(msg.seq, msg)
  }
  for (const msg of delta.messages) {
    bySeq.set(msg.seq, msg)
  }
  const mergedMessages = Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq)
  const messagesOffset = Math.max(0, delta.totalMessages - mergedMessages.length)
  return {
    ...prev,
    etag: delta.etag,
    rosterKey: delta.rosterKey,
    head: delta.head,
    members: delta.members,
    messages: mergedMessages,
    messagesOffset,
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

export function prependEarlierMessages(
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
  const nextOffset =
    result.offset !== undefined
      ? Math.min(prev.messagesOffset, result.offset)
      : Math.max(0, totalMessages - merged.length)
  return {
    ...prev,
    messages: merged,
    messagesOffset: nextOffset,
    totalMessages
  }
}

export function extractSeqReferences(text: string, ownSeq: number): number[] {
  const seen = new Set<number>()
  const refs: number[] = []
  SEQ_REF_RE.lastIndex = 0
  let match = SEQ_REF_RE.exec(text)
  while (match !== null) {
    const seq = Number.parseInt(match[1], 10)
    if (Number.isFinite(seq) && seq > 0 && seq !== ownSeq && !seen.has(seq)) {
      seen.add(seq)
      refs.push(seq)
    }
    match = SEQ_REF_RE.exec(text)
  }
  return refs
}

export function formatSwarmShortTime(ts: number | null, fallbackTime: string): string {
  if (typeof ts === 'number' && Number.isFinite(ts)) {
    const date = new Date(ts)
    const hours = String(date.getHours()).padStart(2, '0')
    const minutes = String(date.getMinutes()).padStart(2, '0')
    const seconds = String(date.getSeconds()).padStart(2, '0')
    return `${hours}:${minutes}:${seconds}`
  }
  const trimmed = fallbackTime.trim()
  if (trimmed.length >= 19 && trimmed[10] === ' ') {
    return trimmed.slice(11, 19)
  }
  return trimmed
}

export function stripSwarmMemberPrefix(member: string, text: string): string {
  const trimmed = text.trim()
  if (!member || !trimmed) {
    return trimmed
  }
  const lowerText = trimmed.toLowerCase()
  const lowerMember = member.toLowerCase()
  if (lowerText.startsWith(`${lowerMember}:`)) {
    return trimmed.slice(member.length + 1).trimStart()
  }
  return trimmed
}

export function memberRoleDisplay(member: SwarmMember): string | null {
  if (isCoordinatorMember(member)) {
    return 'coordinator'
  }
  const role = swarmRoleOf(member.name, member)
  return role && role !== 'worker' ? role : null
}

/** Compute deterministic radial layout for coordinator + task workers (role workers excluded). */
export function computeSwarmGraphLayout(
  members: readonly SwarmMember[],
  edges: readonly SwarmGraphEdge[],
  width = 520,
  height = 240
): { nodes: SwarmGraphNodeLayout[]; filteredEdges: SwarmGraphEdge[] } {
  const visibleMembers = sortSwarmMembers(members).filter((m) => !isRoleWorkerMember(m))
  const visibleNames = new Set(visibleMembers.map((m) => m.name))
  const filteredEdges = edges.filter(
    (edge) => visibleNames.has(edge.from) && visibleNames.has(edge.to) && edge.from !== edge.to
  )
  const inbound = new Map<string, number>()
  const outbound = new Map<string, number>()
  for (const edge of filteredEdges) {
    outbound.set(edge.from, (outbound.get(edge.from) ?? 0) + edge.count)
    inbound.set(edge.to, (inbound.get(edge.to) ?? 0) + edge.count)
  }

  const coordinator = visibleMembers.find((m) => isCoordinatorMember(m)) ?? null
  const workers = visibleMembers.filter((m) => !isCoordinatorMember(m))
  const cx = width / 2
  const cy = height / 2
  const rx = Math.max(100, width / 2 - 74)
  const ry = Math.max(60, height / 2 - 38)

  const nodes: SwarmGraphNodeLayout[] = []
  if (coordinator) {
    nodes.push({
      name: coordinator.name,
      role: coordinator.role,
      status: coordinator.status,
      x: cx,
      y: workers.length > 0 ? cy : cy,
      isCoordinator: true,
      inbound: inbound.get(coordinator.name) ?? 0,
      outbound: outbound.get(coordinator.name) ?? 0
    })
  }

  workers.forEach((worker, index) => {
    const angle = -Math.PI / 2 + (2 * Math.PI * index) / Math.max(1, workers.length)
    nodes.push({
      name: worker.name,
      role: worker.role,
      status: worker.status,
      x: cx + Math.cos(angle) * rx,
      y: cy + Math.sin(angle) * ry,
      isCoordinator: false,
      inbound: inbound.get(worker.name) ?? 0,
      outbound: outbound.get(worker.name) ?? 0
    })
  })

  return { nodes, filteredEdges }
}

export function decodeBase64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

export function encodeBytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000
  let binary = ''
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + CHUNK))
    binary += String.fromCharCode(...slice)
  }
  return btoa(binary)
}
