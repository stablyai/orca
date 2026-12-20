import { randomUUID } from 'node:crypto'
import type { DiffComment } from '../../shared/file-review/diff-comment-types'
import { parseAiReviewOutput } from '../../shared/ai-review/ai-review-findings-parser'
import {
  aiReviewNoteForFilter,
  applyReviewerFindings,
  findingToNote
} from '../../shared/ai-review/ai-review-note-merge'
import { renderAiReviewPrompt } from '../../shared/ai-review/ai-review-prompt'
import type {
  AiReviewCustomReviewer,
  AiReviewFinding,
  AiReviewRange,
  AiReviewRunStatus
} from '../../shared/ai-review/ai-review-types'
import { runGenerationRequest } from '../text-generation/agent-generation-request'
import { prepareLocalCommitMessageAgentEnv } from '../text-generation/execution/commit-message-agent-environment'
import { spawnSourceControlAgent } from '../text-generation/execution/source-control-agent-launch'
import type { AiReviewDiff } from './ai-review-diff'
import { resolveAiReviewer } from './ai-review-reviewers'
import { finishAiReviewRun, updateAiReviewer } from './ai-review-run-registry'
import type { AiReviewHost, AiReviewTarget } from './ai-review-host'
import { getRuntimeDesktopSurface } from '../runtime/construction/runtime-desktop-surface'

const REVIEW_TIMEOUT_MS = 10 * 60_000
const WORKSPACE_REPLACED = 'The workspace was replaced while the review ran.'

export type AiReviewRunContext = {
  host: AiReviewHost
  target: AiReviewTarget
  runId: string
  range: AiReviewRange
  customReviewers: AiReviewCustomReviewer[]
  origin?: string
  isCanceled: () => boolean
  laneId: (reviewerId: string) => string
}

// Writes for one worktree land in order, each on top of the list the previous one left.
const writeQueues = new Map<string, Promise<void>>()

function enqueueNoteWrite(worktreeId: string, write: () => Promise<void>): Promise<void> {
  const next = (writeQueues.get(worktreeId) ?? Promise.resolve()).then(write, write)
  writeQueues.set(worktreeId, next)
  const release = (): void => {
    if (writeQueues.get(worktreeId) === next) {
      writeQueues.delete(worktreeId)
    }
  }
  // Both handlers, so a failed write's rejection stays with the caller and not an unhandled copy.
  void next.then(release, release)
  return next
}

function generalNoteFinding(text: string, diff: AiReviewDiff): AiReviewFinding {
  return {
    filePath: diff.files[0] ?? diff.untracked[0] ?? '',
    lineNumber: 0,
    severity: 'note',
    title: 'General review note',
    body: text
  }
}

async function writeReviewerFindings(
  ctx: AiReviewRunContext,
  reviewerId: string,
  label: string,
  findings: AiReviewFinding[],
  diff: AiReviewDiff
): Promise<number | null> {
  const snapshot = diff.treeOid !== undefined
  const notes = findings.map((finding) =>
    findingToNote(finding, {
      worktreeId: ctx.target.worktreeId,
      runId: ctx.runId,
      reviewerId,
      reviewerLabel: label,
      ...(diff.scope ? { scope: diff.scope } : {}),
      snapshot,
      ...(ctx.origin ? { origin: ctx.origin } : {}),
      now: Date.now(),
      makeId: randomUUID
    })
  )
  let saved: number | null = null
  const canceled = new Error('Review canceled.')
  // Checked before reading the list and again right before the store write, since resolving the
  // write's target can await a scan during which the run is canceled or the checkout replaced.
  const assertStillWritable = (): void => {
    if (ctx.isCanceled()) {
      throw canceled
    }
    // A checkout made again at the same path is another workspace; this run reviewed the old one.
    // Without an id at the start there is nothing to compare: the first metadata write assigns one.
    if (
      ctx.target.instanceId !== undefined &&
      ctx.host.readInstanceId(ctx.target.worktreeId) !== ctx.target.instanceId
    ) {
      throw new Error(WORKSPACE_REPLACED)
    }
  }
  await enqueueNoteWrite(ctx.target.worktreeId, async () => {
    try {
      assertStillWritable()
      const base: DiffComment[] = ctx.host.readNotes(ctx.target.worktreeId) ?? []
      const kind = snapshot ? 'snapshot' : diff.scope === 'branch' ? 'branch' : 'uncommitted'
      const next = applyReviewerFindings(base, reviewerId, notes, kind)
      await ctx.host.writeNotes(ctx.target.selector, next, base, assertStillWritable)
    } catch (error) {
      // A canceled run must not replace the reviewer's earlier findings; it reports as canceled.
      if (error === canceled) {
        return
      }
      throw error
    }
    // A concurrent edit can drop a finding that joined another note; count what the list now holds.
    const filter = { runId: ctx.runId, reviewerId }
    saved = (ctx.host.readNotes(ctx.target.worktreeId) ?? []).filter(
      (note) => aiReviewNoteForFilter(note, filter) !== null
    ).length
  })
  return saved
}

async function runReviewer(
  ctx: AiReviewRunContext,
  reviewerId: string,
  prompt: string,
  diff: AiReviewDiff
): Promise<void> {
  const { worktreeId } = ctx.target
  const resolved = resolveAiReviewer(reviewerId, ctx.range, {
    agentCmdOverrides: ctx.target.agentCmdOverrides,
    customReviewers: ctx.customReviewers
  })
  // The checkout at this path was made again since the run started; its files are not this diff's.
  const replaced = (): boolean =>
    ctx.target.instanceId !== undefined &&
    ctx.host.readInstanceId(worktreeId) !== ctx.target.instanceId
  const fail = (error: string): void =>
    updateAiReviewer(worktreeId, ctx.runId, reviewerId, {
      state: ctx.isCanceled() ? 'canceled' : 'failed',
      error: replaced() && !ctx.isCanceled() ? WORKSPACE_REPLACED : error,
      finishedAt: Date.now()
    })
  if (!resolved.ok) {
    fail(resolved.error)
    return
  }
  updateAiReviewer(worktreeId, ctx.runId, reviewerId, { state: 'running', startedAt: Date.now() })
  const env = await prepareLocalCommitMessageAgentEnv(
    resolved.params.agentId,
    ctx.target.agentEnvironment,
    ctx.target.agentRuntimeTarget
  )
  if (!env.ok) {
    fail(env.error)
    return
  }
  const result = await runGenerationRequest({
    params: resolved.params,
    prompt,
    target: {
      kind: 'local',
      cwd: ctx.target.cwd,
      laneId: ctx.laneId(reviewerId),
      ...(ctx.target.gitOptions.wslDistro ? { wslDistro: ctx.target.gitOptions.wslDistro } : {}),
      ...(env.env ? { env: env.env } : {})
    },
    operation: 'code-review',
    spawnAgent: spawnSourceControlAgent,
    // Checked right before the reviewer process starts, after account preparation and queuing.
    shouldExecute: () => !ctx.isCanceled() && !replaced(),
    timeoutMs: REVIEW_TIMEOUT_MS
  })
  if (!result.success) {
    fail(result.error)
    return
  }
  const parsed = parseAiReviewOutput(result.rawOutput)
  const findings = parsed.generalNote
    ? [...parsed.findings, generalNoteFinding(parsed.generalNote, diff)]
    : parsed.findings
  let saved: number | null
  try {
    saved = await writeReviewerFindings(ctx, reviewerId, resolved.label, findings, diff)
  } catch (error) {
    fail(`Findings could not be saved: ${error instanceof Error ? error.message : String(error)}`)
    return
  }
  if (saved === null) {
    fail('Review canceled.')
    return
  }
  // Failed, so a same-diff retry runs this reviewer again instead of reusing a run that lost findings.
  if (saved < findings.length) {
    fail(`${findings.length - saved} of ${findings.length} findings could not be saved.`)
    return
  }
  updateAiReviewer(worktreeId, ctx.runId, reviewerId, {
    state: 'done',
    findingCount: findings.length,
    ...(parsed.generalNote ? { generalNote: true } : {}),
    finishedAt: Date.now()
  })
}

function describeFinished(status: AiReviewRunStatus): { title: string; body: string } {
  const surface = getRuntimeDesktopSurface()
  const t = (key: string, fallback: string, values?: Record<string, unknown>): string =>
    surface.translateNotification
      ? surface.translateNotification(key, fallback, values)
      : fallback.replace(/\{\{(\w+)\}\}/g, (_m, name: string) => String(values?.[name] ?? ''))
  const total = status.reviewers.reduce((sum, reviewer) => sum + (reviewer.findingCount ?? 0), 0)
  const failed = status.reviewers.filter((reviewer) => reviewer.state === 'failed').length
  return {
    title: t('aiReview.notification.title', 'AI review finished'),
    body: failed
      ? t(
          'aiReview.notification.bodyWithFailures',
          'Findings: {{total}}. Reviewers that failed: {{failed}}',
          { total, failed }
        )
      : t('aiReview.notification.body', 'Findings: {{total}}', { total })
  }
}

/** Runs the reviewers in parallel; status follows through the run registry. */
export async function executeAiReviewRun(
  ctx: AiReviewRunContext,
  reviewerIds: string[],
  diff: AiReviewDiff,
  promptTemplate: string | undefined
): Promise<void> {
  const { worktreeId } = ctx.target
  try {
    const prompt = renderAiReviewPrompt({ ...diff, range: ctx.range, template: promptTemplate })
    await Promise.all(
      reviewerIds.map((reviewerId) =>
        runReviewer(ctx, reviewerId, prompt, diff).catch((error: unknown) =>
          updateAiReviewer(worktreeId, ctx.runId, reviewerId, {
            state: 'failed',
            error: error instanceof Error ? error.message : String(error),
            finishedAt: Date.now()
          })
        )
      )
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    for (const reviewerId of reviewerIds) {
      updateAiReviewer(worktreeId, ctx.runId, reviewerId, {
        state: 'failed',
        error: message,
        finishedAt: Date.now()
      })
    }
  }
  const finished = finishAiReviewRun(worktreeId, ctx.runId)
  if (finished && !ctx.isCanceled()) {
    const { title, body } = describeFinished(finished)
    ctx.host.notify(title, body)
  }
}
