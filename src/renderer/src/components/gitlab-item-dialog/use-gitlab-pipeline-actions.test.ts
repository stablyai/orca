// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  GitLabJobTraceResult,
  GitLabPipelineJob,
  GitLabWorkItem
} from '../../../../shared/gitlab/gitlab-types'
import { useGitLabItemDialogState } from './use-gitlab-item-dialog-state'
import { useGitLabPipelineActions } from './use-gitlab-pipeline-actions'

const mocks = vi.hoisted(() => {
  const traceReplies: {
    resolve: (result: GitLabJobTraceResult) => void
    reject: (error: unknown) => void
  }[] = []
  return { traceReplies }
})

vi.mock('@/runtime/repository-gitlab/gitlab-owner-api', () => ({
  gitLabApiFor: () => ({
    jobTrace: () =>
      new Promise<GitLabJobTraceResult>((resolve, reject) =>
        mocks.traceReplies.push({ resolve, reject })
      )
  })
}))

const ITEM: GitLabWorkItem = {
  id: 'mr-1',
  type: 'mr',
  number: 1,
  title: 'MR',
  state: 'opened',
  url: 'https://gitlab.example/mr/1',
  labels: [],
  updatedAt: '2026-01-01T00:00:00Z',
  author: null,
  repoId: 'repo-1'
}
const RUNNING_JOB: GitLabPipelineJob = {
  id: 7,
  name: 'test',
  stage: 'test',
  status: 'running',
  webUrl: 'https://gitlab.example/jobs/7',
  duration: null
}
const FINISHED_JOB: GitLabPipelineJob = {
  ...RUNNING_JOB,
  status: 'success',
  duration: 10,
  finishedAt: '2026-01-01T00:01:00Z'
}

function render() {
  return renderHook(() => {
    const state = useGitLabItemDialogState(ITEM.id, ITEM.id)
    const actions = useGitLabPipelineActions(ITEM, { repoPath: '/repo' }, state, () => {})
    return { actions, traces: state.jobTraceById }
  })
}

type Hook = ReturnType<typeof render>

function toggle(hook: Hook, job: GitLabPipelineJob): void {
  act(() => {
    void hook.result.current.actions.handleToggleJobTrace(job)
  })
}

async function reply(index: number, result: GitLabJobTraceResult): Promise<void> {
  await act(async () => mocks.traceReplies[index]?.resolve(result))
}

async function reject(index: number, error: unknown): Promise<void> {
  await act(async () => mocks.traceReplies[index]?.reject(error))
}

beforeEach(() => {
  mocks.traceReplies.length = 0
})
afterEach(cleanup)

describe('useGitLabPipelineActions job log', () => {
  it('loads the log again after the first load failed', async () => {
    const hook = render()
    toggle(hook, FINISHED_JOB)
    await reply(0, { ok: false, error: 'boom' })
    expect(hook.result.current.traces[FINISHED_JOB.id]?.error).toBeTruthy()

    toggle(hook, FINISHED_JOB)
    toggle(hook, FINISHED_JOB)
    expect(mocks.traceReplies).toHaveLength(2)
    await reply(1, { ok: true, trace: 'full log' })
    expect(hook.result.current.traces[FINISHED_JOB.id]).toMatchObject({ trace: 'full log' })
  })

  it('loads the log again when it was read before the job finished', async () => {
    const hook = render()
    toggle(hook, RUNNING_JOB)
    await reply(0, { ok: true, trace: 'partial' })

    toggle(hook, RUNNING_JOB)
    toggle(hook, FINISHED_JOB)
    expect(mocks.traceReplies).toHaveLength(2)
    await reply(1, { ok: true, trace: 'full log' })
    expect(hook.result.current.traces[FINISHED_JOB.id]?.trace).toBe('full log')
  })

  it('keeps the log of a job that finished at the same time', async () => {
    const hook = render()
    toggle(hook, FINISHED_JOB)
    await reply(0, { ok: true, trace: 'full log' })

    toggle(hook, FINISHED_JOB)
    toggle(hook, FINISHED_JOB)
    expect(mocks.traceReplies).toHaveLength(1)
    expect(hook.result.current.traces[FINISHED_JOB.id]?.trace).toBe('full log')
  })

  it('shows the IPC failure reason without Electron wrapper text', async () => {
    const hook = render()
    toggle(hook, FINISHED_JOB)
    await reject(
      0,
      new Error("Error invoking remote method 'gitlab:jobTrace': Error: job log unavailable")
    )
    expect(hook.result.current.traces[FINISHED_JOB.id]?.error).toBe('job log unavailable')
  })

  it('keeps the newest load when an older reply arrives last', async () => {
    const hook = render()
    toggle(hook, RUNNING_JOB)
    toggle(hook, RUNNING_JOB)
    toggle(hook, FINISHED_JOB)
    expect(mocks.traceReplies).toHaveLength(2)

    await reply(1, { ok: true, trace: 'new' })
    await reply(0, { ok: true, trace: 'old' })
    expect(hook.result.current.traces[FINISHED_JOB.id]?.trace).toBe('new')
  })
})
