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

it.each(['github', 'gitlab'] as const)(
  'keeps the running seed and does not restart on Stop when returning across a null-eligibility render (%s)',
  (provider) => {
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
                provider,
                review: null,
                canCreate: true,
                blockedReason: null,
                nextAction: null,
                reviewLookupOutcome: 'not_found',
                defaultBaseRef: repoId === 'docs' ? 'origin/release' : 'origin/main'
              }
            : null,
          target,
          settings: { defaultTuiAgent: 'claude' },
          submitting: false,
          prCreationDefaults: { generateDetailsOnOpen: repoId === 'app' },
          generation: {
            generating: record?.status === 'running',
            generateError: record?.error ?? null,
            seedRestoreKey: getPullRequestGenerationSeedRestoreKey({ recordKey, record }),
            seed: record?.seed,
            seedFieldRevisions: record?.seedFieldRevisions,
            onSeedRestored() {
              setRecords((prev) => {
                const current = prev[recordKey]
                const updated = markPullRequestGenerationTerminalSeedRestored({
                  record: current,
                  requestId: current?.context.requestId ?? -1
                })
                return updated ? { ...prev, [recordKey]: updated } : prev
              })
            },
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

    rerender({ repoId: 'app', ready: false })
    rerender({ repoId: 'app', ready: true })
    expect(generatedFor).toEqual(['app'])
    expect(result.current.record?.status).toBe('running')

    rerender({ repoId: 'docs', ready: true })
    act(() => result.current.fields.setBody('Docs notes'))

    rerender({ repoId: 'app', ready: false })
    rerender({ repoId: 'app', ready: true })
    expect(result.current.fields.body).toBe('')
    expect(result.current.fields.title).toBe('Fix warnings')
    expect(result.current.fields.generating).toBe(true)

    act(() => result.current.fields.handleCancelGenerate())
    expect(result.current.record?.status).toBe('canceled')
    expect(result.current.record?.hydrated).toBe(true)
    expect(result.current.fields.generating).toBe(false)
    expect(generatedFor).toEqual(['app'])
  }
)

it('does not restart auto-generation on Stop when returning to an active generation without a seedRestoreKey', () => {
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
        settings: { defaultTuiAgent: 'claude' },
        submitting: false,
        prCreationDefaults: { generateDetailsOnOpen: repoId === 'app' },
        generation: {
          generating: record?.status === 'running',
          generateError: record?.error ?? null,
          seedRestoreKey: null,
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

  rerender({ repoId: 'app', ready: true })
  expect(generatedFor).toEqual(['app'])
  rerender({ repoId: 'docs', ready: true })
  rerender({ repoId: 'app', ready: true })
  expect(result.current.fields.generating).toBe(true)

  act(() => result.current.fields.handleCancelGenerate())
  expect(result.current.record?.status).toBe('canceled')
  expect(result.current.fields.generating).toBe(false)
  expect(generatedFor).toEqual(['app'])
})
