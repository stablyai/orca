// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { PRCheckDetail } from '../../../../../../shared/github/checks/check-types'
import { ChecksPropertyRow } from './pull-request-checks-property-row'

afterEach(cleanup)

const check = (
  name: string,
  status: PRCheckDetail['status'],
  conclusion: PRCheckDetail['conclusion']
) => ({ name, status, conclusion, url: null }) as PRCheckDetail

function renderRow(checks: PRCheckDetail[]) {
  const model = {
    checks,
    checksLoaded: true,
    checksLoading: false,
    checksError: null,
    manualRefreshError: null,
    gitLabPipelineCheck: null,
    stateRequestKey: 'review-1',
    activeWorktreeId: 'wt-1',
    activeReview: { provider: 'github' },
    pr: null,
    repo: null
  } as unknown as Parameters<typeof ChecksPropertyRow>[0]['model']
  render(
    <TooltipProvider>
      <ChecksPropertyRow model={model} coldChecks={false} />
    </TooltipProvider>
  )
}

describe('ChecksPropertyRow', () => {
  it('stays closed on failing and running checks until the user clicks', () => {
    renderRow([check('lint', 'completed', 'failure'), check('build', 'in_progress', null)])
    const trigger = screen.getByRole('button', { expanded: false })
    expect(screen.queryByText('lint')).toBeNull()

    fireEvent.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('lint')).toBeTruthy()
  })
})
