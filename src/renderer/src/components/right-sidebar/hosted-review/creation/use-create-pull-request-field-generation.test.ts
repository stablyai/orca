// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { useState } from 'react'
import { expect, it } from 'vitest'
import {
  createRunningPullRequestGenerationRecord,
  getPullRequestGenerationRecordKey,
  getPullRequestGenerationSeedRestoreKey,
  markPullRequestGenerationTerminalSeedRestored,
  resolvePullRequestGenerationCancel
} from '@/store/slices/hosted-review/generation/pull-request-generation'
import type { PullRequestGenerationRecord } from '@/store/slices/hosted-review/generation/pull-request-generation-state'
import { useCreatePullRequestDialogFields } from './useCreatePullRequestDialogFields'

it('keeps a restored PR generation stopped after returning to its workspace', () => {
  const target = { kind: 'local' } as const
  const { result, rerender } = renderHook(
    (repoId: string) => {
      const workspace = {
        repoId,
        worktreeId: `${repoId}::/${repoId}`,
        worktreePath: `/${repoId}`,
        branch: repoId === 'docs' ? 'guide' : 'landing'
      }
      const [saved, setSaved] = useState<PullRequestGenerationRecord | null>(null)
      const record = saved?.context.repoId === repoId ? saved : null
      const recordKey = getPullRequestGenerationRecordKey(workspace)
      const fields = useCreatePullRequestDialogFields({
        ...workspace,
        open: true,
        eligibility: {
          provider: 'github',
          review: null,
          canCreate: true,
          blockedReason: null,
          nextAction: null,
          reviewLookupOutcome: 'not_found',
          defaultBaseRef: 'origin/main'
        },
        target,
        settings: { defaultTuiAgent: 'claude' },
        submitting: false,
        prCreationDefaults: { generateDetailsOnOpen: repoId === 'docs' },
        generation: {
          generating: record?.status === 'running',
          generateError: null,
          seedRestoreKey: getPullRequestGenerationSeedRestoreKey({ recordKey, record }),
          seed: record?.seed,
          seedFieldRevisions: record?.seedFieldRevisions,
          onSeedRestored() {
            if (record) {
              const { requestId } = record.context
              setSaved(
                markPullRequestGenerationTerminalSeedRestored({ record, requestId }) ?? record
              )
            }
          },
          onGenerate(seed, revisions) {
            const requestId = (record?.context.requestId ?? 0) + 1
            const context = { ...workspace, runtimeTarget: target, requestId }
            setSaved(createRunningPullRequestGenerationRecord(context, seed, revisions))
          },
          onCancelGenerate: () => setSaved(resolvePullRequestGenerationCancel)
        }
      })
      return { fields, record }
    },
    { initialProps: 'docs' }
  )
  expect(result.current.record?.status).toBe('running')
  rerender('site')
  rerender('docs')
  act(() => result.current.fields.handleCancelGenerate())
  expect(result.current.record).toMatchObject({
    context: { requestId: 1 },
    status: 'canceled',
    hydrated: true
  })
})
