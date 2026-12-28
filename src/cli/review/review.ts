import {
  aiReviewRangeLabel,
  type AiReviewRange,
  type AiReviewReviewer,
  type AiReviewRunStatus
} from '#shared/ai-review/ai-review-types'
import type { DiffComment } from '#shared/file-review/diff-comment-types'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { getOptionalStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  getOptionalWorktreeSelector,
  resolveCurrentWorktreeSelector
} from '../workspace-selection/workspace-selector'

const POLL_INTERVAL_MS = 2_000
const DEFAULT_REVIEWERS = ['claude', 'codex']

type StatusResult = { run: AiReviewRunStatus | null; interrupted?: true }

async function worktreeSelector({ flags, cwd, client }: HandlerContext): Promise<string> {
  const explicit = await getOptionalWorktreeSelector(flags, 'worktree', cwd, client)
  if (explicit) {
    return explicit
  }
  if (client.isRemote) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Remote review commands require --worktree because the client cwd cannot identify a server worktree.'
    )
  }
  return resolveCurrentWorktreeSelector(cwd, client)
}

function readRange(flags: Map<string, string | boolean>): AiReviewRange {
  const range = getOptionalStringFlag(flags, 'range') ?? 'uncommitted'
  if (range === 'uncommitted') {
    return { kind: 'uncommitted' }
  }
  const baseRef = getOptionalStringFlag(flags, 'base')
  if (range === 'snapshot') {
    const treeish = getOptionalStringFlag(flags, 'snapshot')
    if (!treeish) {
      throw new RuntimeClientError('invalid_argument', '--range snapshot needs --snapshot <oid>.')
    }
    return { kind: 'snapshot', treeish, ...(baseRef ? { base: baseRef } : {}) }
  }
  if (range !== 'branch') {
    throw new RuntimeClientError(
      'invalid_argument',
      'Invalid --range. Use uncommitted, branch or snapshot.'
    )
  }
  if (!baseRef) {
    throw new RuntimeClientError('invalid_argument', '--range branch needs --base <ref>.')
  }
  return { kind: 'branch', baseRef }
}

async function pickReviewers(ctx: HandlerContext, worktree: string): Promise<string[]> {
  const flag = getOptionalStringFlag(ctx.flags, 'reviewer')
  if (flag) {
    return flag
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean)
  }
  const listed = await ctx.client.call<{ reviewers: AiReviewReviewer[] }>('review.reviewers', {
    worktree
  })
  const available = listed.result.reviewers.filter((reviewer) => reviewer.available)
  const defaults = available.filter((reviewer) => DEFAULT_REVIEWERS.includes(reviewer.id))
  if (defaults.length === 0) {
    throw new RuntimeClientError(
      'reviewer_unavailable',
      'Neither Claude Code nor Codex is installed on this host. Pass --reviewer, see `orca review reviewers`.'
    )
  }
  return defaults.map((reviewer) => reviewer.id)
}

export function formatAiReviewRun(
  run: AiReviewRunStatus | null,
  interrupted?: boolean,
  requestedRunId?: string
): string {
  if (interrupted) {
    // The status reply carries the latest run, which can be a later one; it keeps its own state.
    const lost = requestedRunId
      ? `Review ${requestedRunId} was interrupted.`
      : 'That review was interrupted.'
    return run ? `${lost}\nLatest: ${formatAiReviewRun(run)}` : lost
  }
  if (!run) {
    return 'No AI review has run in this workspace.'
  }
  const header = `Review ${run.runId} (${aiReviewRangeLabel(run.range)}): ${run.state}`
  const rows = run.reviewers.map((reviewer) => {
    const detail =
      reviewer.state === 'done'
        ? `${reviewer.findingCount ?? 0} findings${reviewer.generalNote ? ' (output kept as a general note)' : ''}`
        : (reviewer.error ?? '')
    return `  ${reviewer.label}: ${reviewer.state}${detail ? ` - ${detail}` : ''}`
  })
  return [header, ...rows].join('\n')
}

function formatFindings(findings: readonly DiffComment[]): string {
  if (findings.length === 0) {
    return 'No AI review findings.'
  }
  return findings
    .map((finding) => {
      const lines =
        finding.lineNumber === 0
          ? 'file'
          : finding.startLine
            ? `${finding.startLine}-${finding.lineNumber}`
            : String(finding.lineNumber)
      const tag = finding.aiReview
      return `${finding.id}  ${finding.filePath}:${lines}  [${tag?.reviewerLabel ?? '?'} ${tag?.severity ?? ''}] ${tag?.title ?? ''}`
    })
    .join('\n')
}

// A finished run whose reviewers did not all finish is a failed review for shell callers.
function reviewSucceeded({ run, interrupted }: StatusResult): boolean {
  return (
    !interrupted &&
    run?.state === 'done' &&
    run.reviewers.every((reviewer) => reviewer.state === 'done')
  )
}

async function waitForRun(
  ctx: HandlerContext,
  worktree: string,
  runId: string
): Promise<RuntimeRpcSuccess<StatusResult>> {
  for (;;) {
    const status = await ctx.client.call<StatusResult>('review.status', { worktree, runId })
    if (status.result.interrupted || status.result.run?.state !== 'running') {
      return status
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
  }
}

export const REVIEW_HANDLERS: Record<string, CommandHandler> = {
  'review run': async (ctx) => {
    const worktree = await worktreeSelector(ctx)
    const range = readRange(ctx.flags)
    const reviewers = await pickReviewers(ctx, worktree)
    const origin = getOptionalStringFlag(ctx.flags, 'origin')
    const started = await ctx.client.call<{ run: AiReviewRunStatus; skipped?: true }>(
      'review.run',
      {
        worktree,
        range,
        reviewers,
        ...(origin ? { origin } : {}),
        ...(ctx.flags.get('supersede') === true ? { supersede: true } : {}),
        ...(ctx.flags.get('skip-if-same-diff') === true ? { skipIfSameDiff: true } : {})
      }
    )
    // A skipped run may still be running; wait for it like a new one.
    const settled = started.result.skipped && started.result.run.state !== 'running'
    if (ctx.flags.get('no-wait') === true || settled) {
      printResult(started, ctx.json, ({ run }) => formatAiReviewRun(run))
      if (settled && !reviewSucceeded(started.result)) {
        process.exitCode = 1
      }
      return
    }
    const runId = started.result.run.runId
    const finished = await waitForRun(ctx, worktree, runId)
    printResult(finished, ctx.json, ({ run, interrupted }) =>
      formatAiReviewRun(run, interrupted, runId)
    )
    if (!reviewSucceeded(finished.result)) {
      process.exitCode = 1
    }
  },
  'review findings': async (ctx) => {
    const worktree = await worktreeSelector(ctx)
    const runId = getOptionalStringFlag(ctx.flags, 'run')
    const reviewerId = getOptionalStringFlag(ctx.flags, 'reviewer')
    const origin = getOptionalStringFlag(ctx.flags, 'origin')
    const listed = await ctx.client.call<{ findings: DiffComment[] }>('review.findings', {
      worktree,
      ...(runId ? { runId } : {}),
      ...(reviewerId ? { reviewerId } : {}),
      ...(origin ? { origin } : {}),
      ...(ctx.flags.get('include-sent') === true ? { includeSent: true } : {})
    })
    printResult(listed, ctx.json, ({ findings }) => formatFindings(findings))
  },
  'review reviewers': async (ctx) => {
    const worktree = await worktreeSelector(ctx)
    const listed = await ctx.client.call<{ reviewers: AiReviewReviewer[] }>('review.reviewers', {
      worktree
    })
    printResult(listed, ctx.json, ({ reviewers }) =>
      reviewers
        .map(
          (reviewer) =>
            `${reviewer.id}\t${reviewer.label}\t${reviewer.available ? 'available' : (reviewer.unavailableReason ?? 'unavailable')}`
        )
        .join('\n')
    )
  },
  'review status': async (ctx) => {
    const worktree = await worktreeSelector(ctx)
    const runId = getOptionalStringFlag(ctx.flags, 'run')
    const status = await ctx.client.call<StatusResult>('review.status', {
      worktree,
      ...(runId ? { runId } : {})
    })
    printResult(status, ctx.json, ({ run, interrupted }) =>
      formatAiReviewRun(run, interrupted, runId)
    )
  },
  'review cancel': async (ctx) => {
    const worktree = await worktreeSelector(ctx)
    let runId = getOptionalStringFlag(ctx.flags, 'run')
    if (!runId) {
      const status = await ctx.client.call<StatusResult>('review.status', { worktree })
      runId = status.result.run?.state === 'running' ? status.result.run.runId : undefined
    }
    if (!runId) {
      throw new RuntimeClientError('not_running', 'No AI review is running in this workspace.')
    }
    const canceled = await ctx.client.call<{ canceled: boolean }>('review.cancel', {
      worktree,
      runId
    })
    printResult(canceled, ctx.json, ({ canceled: done }) =>
      done ? 'Canceled the review.' : 'That review is no longer running.'
    )
  }
}
