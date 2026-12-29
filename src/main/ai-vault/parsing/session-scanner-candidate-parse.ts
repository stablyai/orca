import { recoverClaudeJournalTurns } from '../scanners/orca-journal/session-scanner-orca-journal-sources'
import { isTranscriptSourceFailure } from './session-scanner-jsonl-reader'
import {
  physicalSessionCandidates,
  type SessionFileCandidate,
  type SessionFileChoice,
  type SessionParseResult
} from '../session-scanner-types'
import { yieldToEventLoop } from '../../../shared/concurrency/event-loop-yield'
import { isTextTaskRequestSession } from './text-task-request-sessions'
import { candidateFileTime } from '../scanners/antigravity/antigravity-transcript-candidates'
import {
  aiVaultAgentLabel,
  isAiVaultSessionResumableContent,
  isAiVaultSessionRecoverableEmpty,
  type AiVaultScanIssue,
  type AiVaultSession
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import { aiVaultScanIssueText } from '../../../shared/ai-vault/scanning/ai-vault-scan-issue-copy'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { ScannedSessionCollection } from './session-root-dedup'
import type { AntigravityWorkspaceResolver } from '../scanners/antigravity/session-scanner-antigravity-history'
import { activeAntigravityScanTitle } from '../scanners/antigravity/antigravity-workspace-scan'
import {
  parseAgentSessionFileCachedWithKey,
  type SessionParseStats
} from '../parse-cache/session-scanner-parse-cache'
import { recordSessionScanIssue, scanIssueTextFromError } from './session-scan-issues'
import {
  getSessionParseCacheEntry,
  noteSessionParseCacheListed,
  sessionParseCacheKey
} from '../parse-cache/session-parse-cache-store'
import { canStopParsingSessions } from './session-scan-cutoff'
import { throwIfAiVaultScanCancelled } from '../scan-lifecycle/ai-vault-scan-cancellation'
import { noteAiVaultScanWorkChanged } from '../scan-lifecycle/ai-vault-scan-progress'
import { readCursorDesktopProjectCwd } from '../scanners/cursor/session-scanner-cursor-chat-meta'
import { mergeCursorChatMeta } from '../parse-cache/session-scanner-sidecar-enrichment'

const SESSION_PARSE_CONCURRENCY = 8

/** Listed row -> its parse cache key and the row as cached, before host or workspace enrichment. */
export const parsedSessionCacheRows = new WeakMap<
  AiVaultSession,
  { key: string; cached: AiVaultSession }
>()

export async function parseSessionCandidates(args: {
  candidates: SessionFileChoice[]
  limit: number
  platform: NodeJS.Platform
  executionHostId: ExecutionHostId
  issues: AiVaultScanIssue[]
  parseStats: SessionParseStats
  signal?: AbortSignal
  antigravityWorkspaceResolver?: AntigravityWorkspaceResolver
  selectCandidate?: (candidate: SessionFileCandidate) => Promise<boolean>
  admitSession?: (session: AiVaultSession) => boolean
  listed?: boolean
  // Unlimited fill rows stay count-bounded in the hot cache; the database holds the rest.
  keepUnlisted?: boolean
  sessions?: ScannedSessionCollection
  settled?: (choice: SessionFileChoice, parsed: boolean) => void
  onSessionFound?: (session: AiVaultSession) => void
}): Promise<AiVaultSession[]> {
  const sessions = args.sessions ?? new ScannedSessionCollection()
  let nextCutoffIndex = 0
  let nextIndex = 0
  let stopped = false

  const workerCount = Math.min(SESSION_PARSE_CONCURRENCY, args.candidates.length)
  const runWorker = async (): Promise<void> => {
    try {
      while (!stopped) {
        const choiceIndex = nextIndex
        if (choiceIndex >= args.candidates.length) {
          return
        }
        if (choiceIndex > 0 && choiceIndex % 256 === 0) {
          await yieldToEventLoop()
        }
        throwIfAiVaultScanCancelled(args.signal)
        if (stopped || nextIndex >= args.candidates.length) {
          return
        }
        const claimIndex = nextIndex
        if (
          Number.isFinite(args.limit) &&
          sessions.size >= args.limit &&
          claimIndex >= nextCutoffIndex
        ) {
          if (
            canStopParsingSessions(
              sessions,
              args.limit,
              candidateFileTime(args.candidates[claimIndex]?.file)
            )
          ) {
            stopped = true
            return
          }
          // Amortize repeated ranking over the cursor once the session limit is full.
          nextCutoffIndex = args.selectCandidate
            ? Math.max(claimIndex * 2, claimIndex + SESSION_PARSE_CONCURRENCY)
            : claimIndex + SESSION_PARSE_CONCURRENCY
        }
        nextIndex = claimIndex + 1
        const choice = args.candidates[claimIndex]
        const issues: AiVaultScanIssue[] = []
        let selected = false
        let provisional: { candidate: SessionFileCandidate; session: AiVaultSession } | undefined
        let accepted: typeof provisional
        for (const candidate of physicalSessionCandidates(choice)) {
          throwIfAiVaultScanCancelled(args.signal)
          if (args.selectCandidate && !(await args.selectCandidate(candidate))) {
            continue
          }
          selected = true
          const result = await parseSessionCandidate(candidate, {
            platform: args.platform,
            executionHostId: args.executionHostId,
            parseStats: args.parseStats,
            antigravityWorkspaceResolver: args.antigravityWorkspaceResolver,
            admitSession: args.admitSession,
            listed: !args.keepUnlisted && (args.listed ?? true),
            keepCacheRow: args.keepUnlisted,
            signal: args.signal
          })
          throwIfAiVaultScanCancelled(args.signal)
          if (result.issue) {
            issues.push(result.issue)
          }
          if (result.sourceFailed) {
            continue
          }
          if (!result.session && result.issue) {
            break
          }
          if (!result.session || isTextTaskRequestSession(result.session)) {
            provisional = undefined
            break
          }
          if (args.admitSession && !args.admitSession(result.session)) {
            // Antigravity aliases take one cwd from history, so the compact fallback would be rejected too.
            if (candidate.agent === 'antigravity') {
              break
            }
            continue
          }
          const parsed = { candidate, session: result.session }
          if (
            isAiVaultSessionResumableContent(result.session) ||
            isAiVaultSessionRecoverableEmpty(result.session)
          ) {
            accepted = parsed
            break
          }
          provisional ??= parsed
        }
        throwIfAiVaultScanCancelled(args.signal)
        for (const issue of issues) {
          recordSessionScanIssue(args.issues, issue)
        }
        const winner = accepted ?? provisional
        if (winner) {
          if (args.listed === false && !args.keepUnlisted) {
            const { agent, file } = winner.candidate
            noteSessionParseCacheListed(sessionParseCacheKey(agent, file.path))
          }
          if (sessions.add(winner.session)) {
            args.onSessionFound?.(winner.session)
          }
        }
        args.settled?.(choice, selected)
        noteAiVaultScanWorkChanged(args.signal)
      }
    } catch (error) {
      stopped = true
      throw error
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()))

  for (let index = nextIndex; index < args.candidates.length; index++) {
    if (index % 256 === 0) {
      await yieldToEventLoop()
    }
    throwIfAiVaultScanCancelled(args.signal)
    args.settled?.(args.candidates[index], false)
  }
  noteAiVaultScanWorkChanged(args.signal)
  return [...sessions.values()]
}

export async function parseSessionCandidate(
  candidate: SessionFileCandidate,
  context: {
    platform: NodeJS.Platform
    executionHostId: ExecutionHostId
    parseStats: SessionParseStats
    antigravityWorkspaceResolver?: AntigravityWorkspaceResolver
    admitSession?: (session: AiVaultSession) => boolean
    // Unlisted parses remain count-bounded in the hot cache.
    listed: boolean
    // Remember the cache row behind the result, for rows reloaded from the cache later.
    keepCacheRow?: boolean
    signal?: AbortSignal
  }
): Promise<SessionParseResult> {
  const { platform, executionHostId, parseStats, antigravityWorkspaceResolver, signal } = context
  try {
    const { key, session: cached } = await parseAgentSessionFileCachedWithKey(
      candidate,
      platform,
      parseStats,
      undefined,
      signal,
      false,
      context.listed
    )
    let session = cached
    let journalIssue: AiVaultScanIssue | undefined
    if (session?.agent === 'claude' && !isAiVaultSessionResumableContent(session)) {
      try {
        session = await recoverClaudeJournalTurns(session, platform)
      } catch (error) {
        throwIfAiVaultScanCancelled(signal)
        // A failed journal read must not discard the native title or subagent transcripts.
        journalIssue = {
          executionHostId,
          agent: session.agent,
          path: session.filePath,
          ...scanIssueTextFromError(error)
        }
      }
    }
    if (session && candidate.antigravityHistoryPath && antigravityWorkspaceResolver) {
      session = await antigravityWorkspaceResolver.enrich(session, candidate.antigravityHistoryPath)
      const admitted =
        !context.admitSession ||
        context.admitSession(withSessionExecutionHost(session, executionHostId))
      if (admitted) {
        const title = await activeAntigravityScanTitle()?.(
          session.sessionId,
          candidate.antigravityHistoryPath
        )
        if (title) {
          session = { ...session, title, titleKind: 'named' }
        }
      }
    }
    // Keep workspace-derived locations out of the transcript cache so rescans can correct them.
    if (session?.agent === 'cursor' && session.cwd === null) {
      const cwd = await readCursorDesktopProjectCwd(session.filePath, signal)
      if (cwd) {
        session = mergeCursorChatMeta(
          session,
          { cwd, title: null, createdAt: null, updatedAt: null },
          platform
        )
      }
    }
    const listed = session ? withSessionExecutionHost(session, executionHostId) : null
    if (listed && cached && context.keepCacheRow) {
      parsedSessionCacheRows.set(listed, { key, cached })
    }
    return {
      session: listed,
      issue: journalIssue ?? unreadableTranscriptIssue(candidate, session, executionHostId)
    }
  } catch (err) {
    return {
      session: null,
      sourceFailed: isTranscriptSourceFailure(err),
      issue: {
        executionHostId,
        agent: candidate.agent,
        path: candidate.file.path,
        ...scanIssueTextFromError(err)
      }
    }
  }
}

// A filename-derived row does not prove that any conversation was read.
function unreadableTranscriptIssue(
  candidate: SessionFileCandidate,
  session: AiVaultSession | null,
  executionHostId: ExecutionHostId
): AiVaultScanIssue | null {
  if (
    !session ||
    isAiVaultSessionResumableContent(session) ||
    isAiVaultSessionRecoverableEmpty(session)
  ) {
    return null
  }
  const entry = getSessionParseCacheEntry(
    sessionParseCacheKey(candidate.agent, candidate.file.path)
  )
  const skipped = entry?.resume?.skippedRecords ?? entry?.skippedRecords
  if (!skipped?.length) {
    return null
  }
  return {
    executionHostId,
    agent: candidate.agent,
    path: candidate.file.path,
    // Name the parsed writer: a shared discovery root (OMP files under Pi's) can differ from it.
    ...aiVaultScanIssueText('transcriptTooLarge', {
      params: { label: aiVaultAgentLabel(session.agent) }
    })
  }
}

function withSessionExecutionHost(
  session: AiVaultSession,
  executionHostId: ExecutionHostId
): AiVaultSession {
  if (session.executionHostId === executionHostId) {
    return session
  }
  return {
    ...session,
    executionHostId,
    id: `${executionHostId}:${session.agent}:${session.sessionId}:${session.filePath}`
  }
}
