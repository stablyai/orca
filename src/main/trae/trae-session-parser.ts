import type { FileWithMtime } from '../ai-vault/session-scanner-types'
import type { TranscriptMessageSink } from '../ai-vault/transcripts/session-transcript-consumers'
import { parseCodexSessionFile } from '../ai-vault/scanners/codex/session-scanner-codex-parser'
import { createSnapshottableCodexResumeState } from '../ai-vault/scanners/codex/session-scanner-codex-resume-restore'
import { asRecord } from '../ai-vault/parsing/session-record-fields'
import { extractString } from '../../shared/text/trimmed-string'
import {
  readCodexLocalHistory,
  type CodexHistoryRecord
} from '../native-chat/transcript-history/codex/codex-local-history'
import { buildAiVaultResumeCommand } from '../../shared/ai-vault/resume/ai-vault-resume-command'
import { traeCliHomesForSessionFile } from './trae-cli-home'

type TraeHistoryPlan = {
  childMeta: CodexHistoryRecord | undefined
  removed: ReadonlySet<string>
  boundaries: ReadonlyMap<string, number>
}

async function readTraeHistoryPlan(
  filePath: string,
  sessionsRoot: string
): Promise<TraeHistoryPlan> {
  const active: string[] = []
  const known = new Set<string>()
  const removed = new Set<string>()
  const boundaries = new Map<string, number>()
  let childMeta: CodexHistoryRecord | undefined
  const rollback = (index: number) => {
    for (const id of active.splice(index)) {
      removed.add(id)
    }
  }
  await readCodexLocalHistory({
    filePath,
    roots: [sessionsRoot],
    visit: () => {},
    visitRecord: (descriptor) => {
      // A later pass must read this same append-only snapshot.
      boundaries.set(
        descriptor.segmentId,
        Math.max(boundaries.get(descriptor.segmentId) ?? -1, descriptor.offset)
      )
      if (descriptor.selected && descriptor.record?.type === 'session_meta' && !childMeta) {
        childMeta = descriptor
      }
      const record = descriptor.record
      const payload = asRecord(record?.payload)
      if (!record || !payload) {
        return
      }
      if (record.type === 'event_msg') {
        const turnId = extractString(payload.turn_id)
        if (turnId) {
          const scoped = `${descriptor.segmentId}:${turnId}`
          if (!known.has(scoped)) {
            known.add(scoped)
            active.push(scoped)
          }
        }
        if (payload.type === 'thread_rolled_back') {
          const count = payload.num_turns
          if (typeof count === 'number' && Number.isSafeInteger(count) && count > 0) {
            rollback(Math.max(0, active.length - count))
          }
        }
      }
      if (record.type === 'history_mutation' && payload.operation === 'rollback') {
        const target = extractString(payload.target_turn_id)
        const index = target === null ? -1 : active.indexOf(`${descriptor.segmentId}:${target}`)
        if (index >= 0) {
          rollback(index)
        }
      }
    }
  })
  return { childMeta, removed, boundaries }
}

async function parseTraeSession(
  file: FileWithMtime,
  platform: NodeJS.Platform,
  home: string,
  sessionsRoot: string,
  messages?: TranscriptMessageSink
) {
  const plan = await readTraeHistoryPlan(file.path, sessionsRoot)
  const state = createSnapshottableCodexResumeState(file, home, messages)
  if (plan.childMeta?.record) {
    state.consumeLine(JSON.stringify(plan.childMeta.record))
  }
  await readCodexLocalHistory({
    filePath: file.path,
    roots: [sessionsRoot],
    visit: () => {},
    visitRecord: (descriptor) => {
      const boundary = plan.boundaries.get(descriptor.segmentId)
      if (boundary === undefined || descriptor.offset > boundary) {
        return
      }
      const record = descriptor.record
      if (!record || record.type === 'session_meta' || state.shouldStop?.()) {
        return
      }
      const turnId = extractString(asRecord(record.payload)?.turn_id)
      if (turnId && plan.removed.has(`${descriptor.segmentId}:${turnId}`)) {
        return
      }
      state.consumeLine(JSON.stringify(record))
    }
  })
  return state.finalize(platform)
}

export async function parseTraeSessionFile(
  file: FileWithMtime,
  platform: NodeJS.Platform,
  messages?: TranscriptMessageSink
) {
  const homes = traeCliHomesForSessionFile(file.path)
  let session
  try {
    session = await parseTraeSession(
      file,
      platform,
      homes.hostHome,
      homes.hostSessionsRoot,
      messages
    )
  } catch {
    messages?.reset?.()
    session = await parseCodexSessionFile(file, platform, homes.hostHome, undefined, messages)
  }
  return session
    ? {
        ...session,
        id: `${session.executionHostId}:trae:${session.sessionId}:${session.filePath}`,
        agent: 'trae' as const,
        accountHome: { variable: 'TRAECLI_HOME', path: homes.accountHomePath },
        codexHome: null,
        resumeCommand: buildAiVaultResumeCommand({
          agent: 'trae',
          sessionId: session.sessionId,
          cwd: session.cwd,
          platform,
          traeHome: homes.accountHomePath
        })
      }
    : null
}
