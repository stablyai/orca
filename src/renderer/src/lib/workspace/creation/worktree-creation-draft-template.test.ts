import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { prepareWorktreeCreationHooks } from './worktree-creation-hook-preparation'
import { makeVisiblePendingWorktreeCreation } from './pending-worktree-creation.test-fixture'
import type { WorktreeCreationRequest } from './pending-worktree-creation'

const url = 'https://github.com/acme/app/pull/7'

afterEach(() => {
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it.each([
  { decision: 'skip' as const, prompt: url },
  { decision: 'run' as const, prompt: `Check !7 at ${url}` }
])('asks before a committed review template becomes the prompt: $decision', async (row) => {
  const readIssueCommand = vi.fn(async () => {
    // Trust revoked while the read is pending must not let the text through.
    useAppStore.setState({ trustedOrcaHooks: {} })
    return {
      status: 'ok',
      localContent: 'Check !{{issue}} at {{artifact_url}}',
      sharedContent: null,
      effectiveContent: 'Check !{{issue}} at {{artifact_url}}',
      localFilePath: '/repo/.orca/review-command',
      source: 'local'
    }
  })
  vi.stubGlobal('window', { api: { hooks: { readIssueCommand } } })
  const entry = makeVisiblePendingWorktreeCreation('creation-1')
  const request: WorktreeCreationRequest = {
    ...entry.request,
    launchDraftPrompt: url,
    promptDelivery: 'draft',
    hookPreparation: {
      executionHostId: 'local',
      reviewPrompt: { number: 7, artifactUrl: url }
    }
  }
  const asked: unknown[] = []
  useAppStore.setState({
    repos: [{ id: 'repo', path: '/repo', displayName: 'repo', badgeColor: '', addedAt: 0 }],
    trustedOrcaHooks: { repo: { all: { approvedAt: 1 } } },
    pendingWorktreeCreations: { 'creation-1': { ...entry, request } },
    openModal: (_modal, data) => {
      asked.push(data?.scriptContent)
      if (typeof data?.onResolve === 'function') {
        data.onResolve(row.decision)
      }
    }
  })

  const prepared = await prepareWorktreeCreationHooks('creation-1', request)

  expect(asked).toEqual(['Check !{{issue}} at {{artifact_url}}'])
  expect(prepared?.launchDraftPrompt).toBe(row.prompt)
  expect(prepared?.issueCommand).toBeUndefined()
})

it('keeps a task typed on the start page instead of the review template', async () => {
  const readIssueCommand = vi.fn(async () => ({ status: 'ok', localContent: null, source: 'none' }))
  vi.stubGlobal('window', { api: { hooks: { readIssueCommand } } })
  const entry = makeVisiblePendingWorktreeCreation('creation-1')
  const request: WorktreeCreationRequest = {
    ...entry.request,
    quickPrompt: `Only check leaks\n\n${url}`,
    launchDraftPrompt: undefined,
    promptDelivery: 'auto-submit',
    hookPreparation: {
      executionHostId: 'local',
      reviewPrompt: { number: 7, artifactUrl: url }
    }
  }
  useAppStore.setState({ pendingWorktreeCreations: { 'creation-1': { ...entry, request } } })

  const prepared = await prepareWorktreeCreationHooks('creation-1', request)

  expect(prepared).toMatchObject({
    quickPrompt: request.quickPrompt,
    promptDelivery: 'auto-submit'
  })
  expect(prepared?.launchDraftPrompt).toBeUndefined()
})
