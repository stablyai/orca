// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { useAppStore } from '@/store'
import {
  createRunningPullRequestGenerationRecord,
  resolvePullRequestGenerationFailure
} from '@/store/slices/hosted-review/generation/pull-request-generation'
import type { PullRequestGenerationContext } from '@/store/slices/hosted-review/generation/pull-request-generation-state'
import { useGenerateBeforeCreatePullRequest } from './use-generate-before-create-pull-request'

const KEY = 'pr-generation-key'
const fields = { base: 'origin/main', title: 'Seed title', body: '', draft: false }
const revisions = { base: 0, title: 0, body: 0, draft: 0 }

function seedRecord(requestId: number, error: string, status: 'running' | 'failed'): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only status and error
  const context = { requestId } as PullRequestGenerationContext
  const running = createRunningPullRequestGenerationRecord(context, fields, revisions, true)
  const record =
    status === 'failed'
      ? resolvePullRequestGenerationFailure({ record: running, requestId, error })!
      : running
  useAppStore.getState().setPullRequestGenerationRecord(KEY, record)
}

const shownErrors = (createError: string | null): (string | null)[] => [
  useAppStore.getState().pullRequestGenerationRecords[KEY]?.error ?? null,
  createError
]

it('clears previous errors when Create PR starts a new attempt and shows only its failure', async () => {
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: generation defaults read only sourceControlAi
    settings: { sourceControlAi: { agentId: 'claude' } } as never
  })
  let createError: string | null = 'Push failed. Resolve the push error, then try again.'
  const seenAtCreate: (string | null)[][] = []
  const seenAtGenerate: (string | null)[][] = []
  const { result } = renderHook(() =>
    useGenerateBeforeCreatePullRequest({
      aiGenerationEnabled: true,
      canCreate: true,
      clearCreateError: () => {
        createError = null
      },
      createPullRequest: async () => {
        seenAtCreate.push(shownErrors(createError))
        createError = 'Create failed again.'
      },
      fields,
      fieldRevisions: revisions,
      fieldsInitialized: true,
      fieldsAreSeedPlaceholders: true,
      generatePullRequestFields: async () => {
        seenAtGenerate.push(shownErrors(createError))
        seedRecord(2, 'Generation failed again.', 'failed')
        return { result: null }
      },
      generationKey: KEY,
      repo: null
    })
  )

  // After a failed generation, Create PR submits the visible fields directly.
  seedRecord(1, 'Generation timed out after 60s.', 'failed')
  await act(() => result.current.handleCreatePullRequest())
  expect(seenAtCreate).toEqual([[null, null]])
  expect(shownErrors(createError)).toEqual([null, 'Create failed again.'])

  // With no failed generation, Create PR regenerates first; the old create error must not linger under the skeletons.
  useAppStore.setState({ pullRequestGenerationRecords: {} })
  await act(() => result.current.handleCreatePullRequest())
  expect(seenAtGenerate).toEqual([[null, null]])
  expect(shownErrors(createError)).toEqual(['Generation failed again.', null])

  // A click while generation runs is not a new attempt and leaves state alone.
  seedRecord(3, '', 'running')
  createError = 'kept'
  await act(() => result.current.handleCreatePullRequest())
  expect(createError).toBe('kept')
})
