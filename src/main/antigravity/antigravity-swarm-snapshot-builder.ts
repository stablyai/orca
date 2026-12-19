// Async assembly of a full Antigravity Swarm snapshot from roster, board, transcripts, view, and plan.

import { join } from 'node:path'
import {
  currentChannelsOf,
  deriveSwarmBoard,
  effectiveChannels,
  visibleUnreadCount
} from '../../shared/antigravity-swarm/antigravity-swarm-channels'
import {
  computeSwarmStepFailure,
  computeSwarmSystemAttention,
  deriveSwarmMemberStatus
} from '../../shared/antigravity-swarm/antigravity-swarm-transcript-summary'
import type {
  SwarmMember,
  SwarmNarratorStatus,
  SwarmView
} from '../../shared/antigravity-swarm/antigravity-swarm-types'
import {
  collectRawViewFileTargets,
  localSwarmSourceAnchor,
  parseSwarmAnchor,
  parseSwarmMembers,
  parseSwarmPlan,
  sanitizeSwarmView,
  SWARM_ANCHOR_MAX_BYTES,
  SWARM_MEMBERS_MAX_BYTES,
  SWARM_PLAN_MAX_BYTES
} from '../../shared/antigravity-swarm/antigravity-swarm-view-sanitize'
import { readOptionalGitBranch, type RacyStatTextCache } from './antigravity-swarm-file-io'
import type { IncrementalJsonlReader } from './antigravity-swarm-jsonl-tail'
import { resolveCanonicalFileInBrain, type LocatedSwarm } from './antigravity-swarm-paths'
import {
  buildRemoteAnchorState,
  computeNarratorState,
  MAX_VIEW_CACHE_ENTRIES,
  parseRawBoardLines,
  pickNarratorName,
  readSubagentKilled,
  readViewWithCache,
  sha256Short,
  type BuiltSwarmState,
  type CachedViewEntry
} from './antigravity-swarm-snapshot-io'
import type { TranscriptSummaryCache } from './antigravity-swarm-transcript-cache'

export type { BuiltSwarmState, CachedViewEntry }

const MAX_RAW_BOARD_BYTES = 512 * 1024

export async function buildSwarmSnapshotState(
  deps: {
    textCache: RacyStatTextCache
    boardReader: IncrementalJsonlReader
    viewCache: Map<string, CachedViewEntry>
    transcriptCache: TranscriptSummaryCache
    maxViewEntries?: number
  },
  located: LocatedSwarm,
  now: number
): Promise<BuiltSwarmState | null> {
  const [anchorRead, membersRead, planRead] = await Promise.all([
    deps.textCache.read(
      located.brainDir,
      join(located.swarmDir, 'swarm.json'),
      SWARM_ANCHOR_MAX_BYTES
    ),
    deps.textCache.read(
      located.brainDir,
      join(located.swarmDir, 'members.json'),
      SWARM_MEMBERS_MAX_BYTES
    ),
    deps.textCache.read(located.brainDir, join(located.swarmDir, 'plan.json'), SWARM_PLAN_MAX_BYTES)
  ])
  const sourceAnchor =
    (anchorRead.kind === 'ok'
      ? parseSwarmAnchor(anchorRead.text, located.swarmRootConvId)
      : null) ?? localSwarmSourceAnchor(located.swarmRootConvId)

  if (membersRead.kind !== 'ok') {
    return sourceAnchor.isLocal
      ? null
      : buildRemoteAnchorState(located.swarmRootConvId, sourceAnchor)
  }
  const roster = parseSwarmMembers(membersRead.text)
  if (!roster) {
    return null
  }

  const rosterMembers = Object.values(roster.members)
  await Promise.all(
    rosterMembers.map(async (member) => {
      if (!member.killed && member.role !== 'coordinator' && member.conversationId) {
        if (
          await readSubagentKilled(
            deps.textCache,
            located.brainDir,
            located.swarmRootConvId,
            member.conversationId
          )
        ) {
          member.killed = true
        }
      }
    })
  )

  const boardRead = await deps.boardReader.read(
    located.brainDir,
    join(located.swarmDir, 'board.jsonl')
  )
  const rawMsgs = parseRawBoardLines(boardRead.lines)
  const derived = deriveSwarmBoard(roster.members, rawMsgs)
  const lastMsg = derived.messages.at(-1)
  const head = lastMsg ? lastMsg.seq || derived.messages.length : 0
  const plan = planRead.kind === 'ok' ? parseSwarmPlan(planRead.text) : null

  const narratorName = pickNarratorName(roster)
  const narratorConvId = narratorName ? (roster.members[narratorName]?.conversationId ?? '') : ''
  const viewRaw = await readViewWithCache(
    deps.textCache,
    deps.viewCache,
    located,
    narratorConvId,
    deps.maxViewEntries ?? MAX_VIEW_CACHE_ENTRIES
  )

  // Keep canonicalized file allowlist strictly internal to view sanitization (never sent over RPC).
  const allowedFiles = new Set<string>()
  if (viewRaw.raw) {
    const targets = collectRawViewFileTargets(viewRaw.raw)
    const canonicals = await Promise.all(
      targets.map(async (target) => ({
        target,
        real: await resolveCanonicalFileInBrain(located.brainDir, target)
      }))
    )
    for (const item of canonicals) {
      if (item.real) {
        allowedFiles.add(item.target)
      }
    }
  }

  const memberDetails = await Promise.all(
    rosterMembers.map(async (m) => {
      const [{ summary, key: trKey }, branch] = await Promise.all([
        deps.transcriptCache.summarize(located.brainDir, m.conversationId),
        (m.workspaceMode === 'share' || m.workspaceMode === 'branch') && m.workspace
          ? readOptionalGitBranch(m.workspace)
          : Promise.resolve(undefined)
      ])
      return { m, summary, trKey, branch }
    })
  )

  const trKeys: string[] = []
  const members: SwarmMember[] = []
  for (const { m, summary, trKey, branch } of memberDetails) {
    trKeys.push(`${m.name}:${trKey}:${m.killed ? 1 : 0}`)
    const status = deriveSwarmMemberStatus(m, summary)
    const failure = computeSwarmStepFailure(summary, now)
    const postStats = derived.postsByAgent.get(m.name) ?? {
      posts: 0,
      lastPostSeq: 0,
      lastPostTime: '',
      lastPostTs: null
    }
    let unread = Math.max(0, head - m.lastReadSeq)
    let channels: string[] | undefined
    if (derived.channels.length > 0) {
      const cur = currentChannelsOf(m.name, m.channels, rawMsgs)
      unread = visibleUnreadCount(
        m.name,
        m.storedRole,
        cur,
        rawMsgs,
        m.lastReadSeq,
        derived.channels
      )
      channels = effectiveChannels(m.storedRole, cur, m.name)
    }
    members.push({
      name: m.name,
      conversationId: m.conversationId,
      model: m.model,
      ...(m.appliedModel ? { appliedModel: m.appliedModel } : {}),
      ...(m.desiredModel ? { desiredModel: m.desiredModel } : {}),
      role: m.role,
      wakeMode: m.wakeMode,
      ...(m.phase ? { phase: m.phase } : {}),
      ...(m.desiredState ? { desiredState: m.desiredState } : {}),
      status,
      waitSince: m.waitSince,
      lastReadSeq: m.lastReadSeq,
      unread,
      lastNudgedSeq: m.lastNudgedSeq,
      lastParkBlockedSeq: m.lastParkBlockedSeq,
      killed: m.killed,
      steps: summary?.steps ?? 0,
      activity: summary?.activity ?? '',
      activityKind: summary?.activityKind ?? '',
      ...(summary?.background ? { background: true } : {}),
      replied: Boolean(summary?.replied),
      replyAsk: summary?.replyAsk ?? '',
      ...(summary?.approvalPending ? { approvalPending: true } : {}),
      narrator: m.narratorRank >= 0,
      roleWorker: m.roleWorker,
      failure,
      transcriptMtime: summary?.mtime ?? 0,
      ...(m.workspaceMode ? { workspaceMode: m.workspaceMode } : {}),
      ...(m.workspace ? { workspace: m.workspace } : {}),
      ...(branch ? { branch } : {}),
      ...postStats,
      ...(channels ? { channels } : {}),
      ...(m.owner ? { owner: m.owner } : {}),
      ...(m.updatedAt ? { updatedAt: m.updatedAt } : {})
    })
  }
  members.sort(
    (a, b) =>
      (a.role === 'coordinator' ? 0 : 1) - (b.role === 'coordinator' ? 0 : 1) ||
      a.name.localeCompare(b.name)
  )

  const sanitizedView: SwarmView | null = viewRaw.raw
    ? sanitizeSwarmView(viewRaw.raw, { head, members, allowedFiles })
    : null
  const nm = narratorName ? (members.find((m) => m.name === narratorName) ?? null) : null
  const narratorState = computeNarratorState(nm)
  const narrator: SwarmNarratorStatus | null = nm
    ? {
        name: nm.name,
        conversationId: nm.conversationId,
        state: narratorState,
        reason: nm.failure?.kind ?? '',
        detail: nm.failure?.text ?? '',
        lastReadSeq: nm.lastReadSeq,
        transcriptMtime: nm.transcriptMtime
      }
    : null

  const systemAttention = computeSwarmSystemAttention(members, now)
  const listedFramePaths = new Set<string>([
    ...(sanitizedView?.reel?.frames ?? []).map((f) => f.path),
    ...derived.frames.map((f) => f.path)
  ])
  const rosterKey = sha256Short(
    `${boardRead.epoch}|${members.map((m) => `${m.name}:${m.role}:${m.roleWorker ? 1 : 0}:${(m.channels ?? []).join(',')}`).join('|')}`
  )
  const etag = sha256Short(
    [
      located.swarmRootConvId,
      membersRead.mtimeMs,
      membersRead.size,
      membersRead.stat.contentHash ?? '',
      boardRead.mtimeMs,
      boardRead.size,
      boardRead.ino,
      boardRead.epoch,
      trKeys.join(','),
      viewRaw.etagPart,
      planRead.kind === 'ok' ? `${planRead.mtimeMs}:${planRead.size}` : 'noplan',
      systemAttention.map((a) => `${a.id}:${a.detail}`).join(',')
    ].join('|')
  )
  const rawBoardText =
    boardRead.lines.length > 0
      ? `${boardRead.lines.join('\n')}\n`.slice(0, MAX_RAW_BOARD_BYTES)
      : ''

  return {
    snapshot: {
      id: located.swarmRootConvId,
      title: roster.title,
      sourceAnchor,
      etag,
      rosterKey,
      head,
      members,
      messages: derived.messages,
      messagesOffset: 0,
      totalMessages: derived.messages.length,
      nonControlCount: derived.nonControlCount,
      firstPostTs: derived.firstPostTs,
      channels: derived.channels,
      ...(derived.channels.length > 0 ? { channelCounts: derived.channelCounts } : {}),
      edges: derived.edges,
      narrator,
      narratorState,
      view: sanitizedView,
      viewError: viewRaw.error,
      viewMtime: viewRaw.mtime,
      plan,
      frames: derived.frames,
      systemAttention
    },
    allMessages: derived.messages,
    listedFramePaths,
    rawFiles: {
      members: membersRead.text,
      board: rawBoardText,
      view: viewRaw.rawText,
      plan: planRead.kind === 'ok' ? planRead.text : ''
    }
  }
}
