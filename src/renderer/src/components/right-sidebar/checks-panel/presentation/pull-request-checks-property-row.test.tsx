// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  PRCheckDetail,
  PRCheckRunDetails
} from '../../../../../../shared/github/checks/check-types'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ChecksPropertyRow } from './pull-request-checks-property-row'

type RowModel = Parameters<typeof ChecksPropertyRow>[0]['model']

function check(
  name: string,
  checkRunId: number,
  status: PRCheckDetail['status'],
  conclusion: PRCheckDetail['conclusion']
): PRCheckDetail {
  return { name, status, conclusion, url: null, checkRunId }
}

function renderRow(
  checks: PRCheckDetail[],
  load: (c: PRCheckDetail) => Promise<PRCheckRunDetails | null>
) {
  const model = (next: PRCheckDetail[]) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the row reads only these fields.
    ({
      checks: next,
      gitLabPipelineCheck: null,
      checksError: null,
      manualRefreshError: null,
      checksLoaded: true,
      checksLoading: false,
      stateRequestKey: 'review-1',
      handleLoadCheckDetails: load,
      activeWorktreeId: null,
      activeReview: null,
      repo: null,
      pr: null,
      getGitLabProjectRef: () => null,
      handleRefresh: vi.fn()
    }) as unknown as RowModel
  const view = render(<ChecksPropertyRow model={model(checks)} coldChecks={false} />, {
    wrapper: TooltipProvider
  })
  return (next: PRCheckDetail[]) =>
    view.rerender(<ChecksPropertyRow model={model(next)} coldChecks={false} />)
}

afterEach(cleanup)

describe('ChecksPropertyRow', () => {
  it('stays closed until clicked, then reloads an open log when its check finishes', async () => {
    const load = vi.fn(async (c: PRCheckDetail): Promise<PRCheckRunDetails> => ({
      name: c.name,
      status: c.status,
      conclusion: c.conclusion,
      url: null,
      detailsUrl: null,
      startedAt: null,
      completedAt: null,
      title: null,
      summary: null,
      text: null,
      annotations: [],
      jobs: []
    }))
    const failed = check('lint', 2, 'completed', 'failure')
    const rerender = renderRow([check('build', 1, 'in_progress', null), failed], load)
    const trigger = screen.getByRole('button', { expanded: false })
    expect(screen.queryByRole('button', { name: /build/ })).toBeNull()

    fireEvent.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    // Opening the list never opens the failed check's log by itself.
    expect(load).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: /build/ }))
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1))
    await act(async () => {})

    rerender([check('build', 1, 'completed', 'failure'), failed])
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2))
    expect(load.mock.calls[1][0].status).toBe('completed')
  })
})
