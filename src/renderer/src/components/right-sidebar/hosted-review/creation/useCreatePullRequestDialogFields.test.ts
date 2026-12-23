// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { useState } from 'react'
import { expect, it } from 'vitest'
import {
  createRunningPullRequestGenerationRecord,
  getPullRequestGenerationRecordKey,
  getPullRequestGenerationSeedRestoreKey,
  resolvePullRequestGenerationCancel
} from '@/store/slices/hosted-review/generation/pull-request-generation'
import type { HostedReviewCreationEligibility } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { PullRequestGenerationRecord } from '@/store/slices/hosted-review/generation/pull-request-generation-state'
import { getWorktreeOperationStore } from '../../source-control/panel/worktree-operation-store'
import { useCreatePullRequestDialogFields } from './useCreatePullRequestDialogFields'

it('auto-generates once per workspace, seeded from that workspace, across A -> B -> A switches', () => {
  const generatedFor: string[] = []
  const { result, rerender } = renderHook(
    ({ repoId, ready }) => {
      const [records, setRecords] = useState<Record<string, PullRequestGenerationRecord>>({})
      const target = { kind: 'local' } as const
      const workspace = {
        repoId,
        worktreeId: `${repoId}::/${repoId}`,
        worktreePath: `/${repoId}`,
        branch: repoId === 'docs' ? 'rewrite-guide' : 'fix-warnings'
      }
      const recordKey = getPullRequestGenerationRecordKey(workspace) ?? ''
      const record = records[recordKey] ?? null
      const updateRecord = (next: PullRequestGenerationRecord | null): void => {
        if (next) {
          setRecords((prev) => ({ ...prev, [recordKey]: next }))
        }
      }
      const fields = useCreatePullRequestDialogFields({
        ...workspace,
        open: true,
        eligibility: ready
          ? {
              provider: 'github',
              review: null,
              canCreate: true,
              blockedReason: null,
              nextAction: null,
              reviewLookupOutcome: 'not_found',
              defaultBaseRef: repoId === 'docs' ? 'origin/release' : 'origin/main'
            }
          : null,
        target,
        operationStore: getWorktreeOperationStore(workspace.worktreeId, null, undefined),
        settings: { defaultTuiAgent: 'claude' },
        submitting: false,
        prCreationDefaults: { generateDetailsOnOpen: repoId === 'app' },
        generation: {
          generating: record?.status === 'running',
          generateError: record?.error ?? null,
          seedRestoreKey: getPullRequestGenerationSeedRestoreKey({ recordKey, record }),
          seed: record?.seed,
          seedFieldRevisions: record?.seedFieldRevisions,
          onGenerate(seed, revisions) {
            generatedFor.push(repoId)
            updateRecord(
              createRunningPullRequestGenerationRecord(
                { ...workspace, runtimeTarget: target, requestId: generatedFor.length },
                seed,
                revisions
              )
            )
          },
          onCancelGenerate() {
            updateRecord(resolvePullRequestGenerationCancel(record))
          }
        }
      })
      return { fields, record }
    },
    { initialProps: { repoId: 'docs', ready: true } }
  )
  act(() => result.current.fields.setBody('Unpublished guide notes'))
  act(() => result.current.fields.setDraft(true))
  rerender({ repoId: 'app', ready: false })
  rerender({ repoId: 'app', ready: true })

  expect(result.current.record).toMatchObject({
    context: { repoId: 'app', branch: 'fix-warnings' },
    seed: { base: 'origin/main', title: 'Fix warnings', body: '', draft: false }
  })
  expect(result.current.fields.body).toBe('')

  rerender({ repoId: 'docs', ready: true })
  rerender({ repoId: 'app', ready: true })
  act(() => result.current.fields.handleCancelGenerate())

  expect(result.current.record?.status).toBe('canceled')
  expect(generatedFor).toEqual(['app'])
})

it('keeps typed text for its own workspace until that branch has a pull request', () => {
  type Eligibility = Pick<HostedReviewCreationEligibility, 'canCreate' | 'blockedReason'>
  const ready: Eligibility = { canCreate: true, blockedReason: null }
  const open = () =>
    renderHook(
      ({ repoId, canCreate, blockedReason }) =>
        useCreatePullRequestDialogFields({
          repoId,
          worktreeId: `${repoId}::/${repoId}`,
          worktreePath: `/${repoId}`,
          branch: `fix-${repoId}`,
          open: canCreate,
          eligibility: {
            provider: 'github',
            review: null,
            canCreate,
            blockedReason,
            nextAction: null,
            reviewLookupOutcome: 'not_found',
            defaultBaseRef: 'origin/main',
            body: 'Template'
          },
          target: { kind: 'local' },
          operationStore: getWorktreeOperationStore(`${repoId}::/${repoId}`, null, undefined),
          settings: { defaultTuiAgent: 'claude' },
          submitting: false
        }),
      { initialProps: { repoId: 'one', ...ready } }
    )
  const shown = ({ result }: ReturnType<typeof open>) => [result.current.title, result.current.body]

  const first = open()
  act(() => first.result.current.setTitle('Typed title'))
  act(() => first.result.current.setBody(''))
  first.rerender({ repoId: 'one', canCreate: false, blockedReason: 'dirty' })
  first.rerender({ repoId: 'two', ...ready })
  expect(shown(first)).toEqual(['Fix two', 'Template'])
  first.rerender({ repoId: 'one', ...ready })
  expect(shown(first)).toEqual(['Typed title', ''])
  first.unmount()

  const second = open()
  expect(shown(second)).toEqual(['Typed title', ''])
  second.rerender({ repoId: 'one', canCreate: false, blockedReason: 'existing_review' })
  second.rerender({ repoId: 'one', ...ready })
  expect(shown(second)).toEqual(['Fix one', 'Template'])
})
