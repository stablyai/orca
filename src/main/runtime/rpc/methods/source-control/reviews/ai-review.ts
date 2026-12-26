// Review with AI: reviewers run on the host that owns the worktree; findings land as tagged diff notes.
import {
  AiReviewCancelParams,
  AiReviewFindingsParams,
  AiReviewRunParams,
  AiReviewStatusParams
} from '../../../../../../shared/rpc-contract/source-control/ai-review-params'
import { WorktreeSelector } from '../../../../../../shared/rpc-contract/source-control/git-core-params'
import type { AiReviewRunStatus } from '../../../../../../shared/ai-review/ai-review-types'
import { defineMethod, defineStreamingMethod } from '../../../core'
import { bindStructuredAgentSessionStream } from '../../structured-sessions/subscriptions/structured-agent-session-status-stream'

type AiReviewStatusResult = { run: AiReviewRunStatus | null; interrupted?: true }

export const AI_REVIEW_METHODS = [
  defineMethod({
    name: 'review.reviewers',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: WorktreeSelector,
    handler: async (params, { runtime }) => {
      const target = await runtime.resolveAiReviewTarget(params.worktree)
      const { listAiReviewReviewers, readHostCustomReviewers } =
        await import('../../../../../ai-review/ai-review-reviewers')
      return {
        reviewers: await listAiReviewReviewers({
          wslDistro: target.gitOptions.wslDistro,
          agentCmdOverrides: target.agentCmdOverrides,
          customReviewers: readHostCustomReviewers(target.hostSettings?.customReviewers)
        })
      }
    }
  }),
  defineMethod({
    name: 'review.run',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: AiReviewRunParams,
    handler: async (params, { runtime }) => {
      const [{ startAiReview }, { runtimeAiReviewHost }] = await Promise.all([
        import('../../../../../ai-review/ai-review-start'),
        import('../../../../../ai-review/ai-review-runtime-host')
      ])
      return startAiReview(runtimeAiReviewHost(runtime), {
        worktree: params.worktree,
        range: params.range,
        reviewers: params.reviewers,
        ...(params.promptTemplate !== undefined ? { promptTemplate: params.promptTemplate } : {}),
        ...(params.origin ? { origin: params.origin } : {}),
        ...(params.supersede ? { supersede: true } : {}),
        ...(params.skipIfSameDiff ? { skipIfSameDiff: true } : {})
      })
    }
  }),
  defineMethod({
    name: 'review.status',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: AiReviewStatusParams,
    handler: async (params, { runtime }): Promise<AiReviewStatusResult> => {
      const target = await runtime.resolveAiReviewTarget(params.worktree)
      const { getLatestAiReviewRun } =
        await import('../../../../../ai-review/ai-review-run-registry')
      const run = getLatestAiReviewRun(target.worktreeId) ?? null
      if (params.runId && run?.runId !== params.runId) {
        return { run, interrupted: true }
      }
      return { run }
    }
  }),
  defineMethod({
    name: 'review.findings',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: AiReviewFindingsParams,
    handler: async (params, { runtime }) => {
      const target = await runtime.resolveAiReviewTarget(params.worktree)
      const notes = runtime.requireStore().getWorktreeMeta(target.worktreeId)?.diffComments ?? []
      const { aiReviewNoteForFilter } =
        await import('../../../../../../shared/ai-review/ai-review-note-merge')
      const findings = notes.flatMap((note) => {
        const shown =
          params.includeSent === true || note.sentAt === undefined
            ? aiReviewNoteForFilter(note, params)
            : null
        return shown ? [shown] : []
      })
      return { worktreeId: target.worktreeId, findings }
    }
  }),
  defineMethod({
    name: 'review.cancel',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: AiReviewCancelParams,
    handler: async (params, { runtime }) => {
      const target = await runtime.resolveAiReviewTarget(params.worktree)
      const { cancelAiReviewRun } = await import('../../../../../ai-review/ai-review-run-registry')
      return { canceled: cancelAiReviewRun(params.runId, target.worktreeId) }
    }
  }),
  // Emits every status change of runs in one worktree; the first frame is the latest run, if any.
  defineStreamingMethod({
    name: 'review.subscribe',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: AiReviewStatusParams,
    handler: async (params, ctx, emit) => {
      const target = await ctx.runtime.resolveAiReviewTarget(params.worktree)
      const registry = await import('../../../../../ai-review/ai-review-run-registry')
      let dispose = (): void => {}
      const frame = ctx.requestId ? `:${ctx.requestId}` : ''
      const stream = bindStructuredAgentSessionStream(
        ctx,
        `review:${target.worktreeId}:${ctx.connectionId ?? 'local'}${frame}`,
        () => dispose()
      )
      if (stream.isClosed()) {
        return
      }
      dispose = registry.subscribeAiReviewRuns(target.worktreeId, (run) => {
        if (!stream.isClosed()) {
          emit({ run })
        }
      })
      emit({ run: registry.getLatestAiReviewRun(target.worktreeId) ?? null })
    }
  })
] as const
