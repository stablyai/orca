// @vitest-environment happy-dom
import { cleanup, render, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type {
  CopilotAccountStatus,
  ProviderRateLimits
} from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { CopilotAccountsSection } from './CopilotAccountsSection'

const UNCONFIRMED = 'The sign-in for this reading is not confirmed.'
const UNMATCHED = 'These credits are not from the Copilot CLI login shown here.'

const ACCOUNT: CopilotAccountStatus = {
  signedIn: true,
  login: 'octocat',
  planType: 'pro',
  error: null
}

function usage(login: string | null): ProviderRateLimits {
  return {
    provider: 'copilot',
    status: 'ok',
    session: null,
    weekly: null,
    updatedAt: 1,
    error: null,
    usageMetadata: { copilotLogin: login },
    buckets: [
      {
        name: 'AIC',
        usedPercent: 12,
        windowMinutes: 43_200,
        resetsAt: null,
        resetDescription: null
      }
    ]
  }
}

function aicRow(container: HTMLElement): HTMLElement {
  const label = within(container).getByText('AIC left')
  const row = label.parentElement
  if (!row) {
    throw new Error('AIC value row is missing')
  }
  return row
}

afterEach(() => {
  cleanup()
})

it('shows the unconfirmed sign-in notice beside the AIC value', () => {
  const { container } = render(<CopilotAccountsSection status={ACCOUNT} usage={usage(null)} />)
  const row = aicRow(container)
  expect(row.textContent).toContain('88%')
  expect(row.textContent).toContain(UNCONFIRMED)
  expect(row.textContent).not.toContain(UNMATCHED)
})

it('shows the mismatched login notice beside the AIC value', () => {
  const { container } = render(
    <CopilotAccountsSection status={ACCOUNT} usage={usage('other-user')} />
  )
  const row = aicRow(container)
  expect(row.textContent).toContain('88%')
  expect(row.textContent).toContain(UNMATCHED)
  expect(row.textContent).not.toContain(UNCONFIRMED)
})

it('hides the login notice when the reading matches the shown account', () => {
  const { container } = render(<CopilotAccountsSection status={ACCOUNT} usage={usage('octocat')} />)
  const row = aicRow(container)
  expect(row.textContent).toContain('88%')
  expect(row.textContent).toContain('AIC left')
  expect(container.textContent).not.toContain(UNCONFIRMED)
  expect(container.textContent).not.toContain(UNMATCHED)
  expect(container.textContent).toMatch(/this account.s AI credits/)
})
