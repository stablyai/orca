// @vitest-environment happy-dom
import { cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type {
  CopilotAccountStatus,
  ProviderRateLimits
} from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { useAppStore } from '../../../../store/index'
import { COPILOT_UNCONFIRMED_TEXT } from '../../../../../../shared/agent-usage/rate-limits/copilot-unconfirmed'
import { CopilotAccountsSection } from './CopilotAccountsSection'

const UNCONFIRMED = 'The sign-in for this reading is not confirmed.'
const UNMATCHED = 'These credits are not from the Copilot CLI login shown here.'

const ACCOUNT: CopilotAccountStatus = {
  signedIn: true,
  login: 'octocat',
  planType: 'pro',
  error: null,
  configRead: 'ok'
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

it('shows a read error instead of the signed-out guidance and does not show the AIC value', () => {
  const { container } = render(
    <CopilotAccountsSection
      status={{
        signedIn: false,
        login: null,
        planType: null,
        error: 'Unable to read Copilot sign-in',
        configRead: 'read-error'
      }}
      usage={usage('octocat')}
    />
  )
  expect(container.textContent).toContain('Unable to read Copilot sign-in')
  expect(container.textContent).not.toContain(COPILOT_UNCONFIRMED_TEXT)
  expect(container.textContent).not.toContain('No Copilot CLI sign-in found')
  expect(container.textContent).not.toContain('copilot login')
  expect(container.textContent).not.toContain('88%')
  expect(container.textContent).not.toContain('AIC left')
})

it('shows the same unconfirmed sentence as the chip and does not attribute leftover AIC', () => {
  const { container } = render(
    <CopilotAccountsSection
      status={{
        signedIn: false,
        login: null,
        planType: null,
        error: null,
        configRead: 'unconfirmed'
      }}
      usage={usage('cli-user')}
    />
  )
  expect(container.textContent).toContain(COPILOT_UNCONFIRMED_TEXT)
  expect(container.textContent).not.toContain('No Copilot CLI sign-in found')
  expect(container.textContent).not.toContain('copilot login')
  expect(container.textContent).not.toContain('88%')
  expect(container.textContent).not.toContain('AIC left')
  expect(container.textContent).not.toContain('cli-user')
})

it('shows the signed-out guidance only after a successful read with no login', () => {
  const { container } = render(
    <CopilotAccountsSection
      status={{
        signedIn: false,
        login: null,
        planType: null,
        error: null,
        configRead: 'ok'
      }}
      usage={usage(null)}
    />
  )
  expect(container.textContent).toContain('No Copilot CLI sign-in found')
  expect(container.textContent).toContain('copilot login')
})

it('re-reads sign-in after a refresh that keeps the previous usage', async () => {
  const previousApi = window.api
  const previousRefresh = useAppStore.getState().refreshRateLimits
  const previousLimits = useAppStore.getState().rateLimits
  const unconfirmed = {
    signedIn: false,
    login: null,
    planType: null,
    error: null,
    configRead: 'unconfirmed' as const
  }
  const getStatus = vi.fn().mockResolvedValueOnce(unconfirmed).mockResolvedValueOnce(unconfirmed)
  Reflect.set(window, 'api', {
    ...previousApi,
    copilotAccounts: {
      getStatus,
      openSettingsSurface: async () => 7,
      closeSettingsSurface: async () => undefined
    }
  })
  useAppStore.setState({
    rateLimits: { ...previousLimits, copilot: usage('a') },
    refreshRateLimits: async () => undefined
  })
  const view = render(<CopilotAccountsSection />)
  try {
    expect(await view.findByText(COPILOT_UNCONFIRMED_TEXT)).toBeTruthy()
    expect(view.container.textContent).not.toContain('88%')
    fireEvent.click(view.getByRole('button', { name: 'Refresh usage' }))
    expect(await view.findByText(COPILOT_UNCONFIRMED_TEXT)).toBeTruthy()
    expect(view.container.textContent).not.toContain('88%')
    expect(getStatus).toHaveBeenCalledTimes(2)
  } finally {
    view.unmount()
    Reflect.set(window, 'api', previousApi)
    useAppStore.setState({ refreshRateLimits: previousRefresh, rateLimits: previousLimits })
  }
})
