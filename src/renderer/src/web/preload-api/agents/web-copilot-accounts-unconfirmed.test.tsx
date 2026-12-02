// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { CopilotAccountsSection } from '../../../components/settings/accounts/providers/CopilotAccountsSection'
import { ProviderPanel } from '../../../components/status-bar/usage/provider-usage-panel'
import { ProviderSegment } from '../../../components/status-bar/usage/StatusBarProviderSegment'
import {
  COPILOT_UNCONFIRMED_TEXT,
  copilotUnconfirmedUsage
} from '../../../../../shared/agent-usage/rate-limits/copilot-unconfirmed'
import { installWebPreloadApi } from '../../web-preload-api'
import { createCopilotAccountsApi } from './web-agent-accounts-api'

const HOST_CAN_READ = 'Copilot sign-in details are only readable on the computer running Orca.'

afterEach(() => {
  cleanup()
  Reflect.deleteProperty(window, 'api')
  Reflect.deleteProperty(window, '__ORCA_WEB_CLIENT__')
})

it('runs the real web preload and uses the same unconfirmed sentence', async () => {
  installWebPreloadApi()
  const installed = await window.api.copilotAccounts.getStatus()
  const direct = await createCopilotAccountsApi().getStatus()
  expect(installed).toEqual(direct)
  expect(installed).toEqual({
    signedIn: false,
    login: null,
    planType: null,
    error: null,
    configRead: 'unconfirmed'
  })
  expect(JSON.stringify(installed)).not.toContain(HOST_CAN_READ)
  expect(JSON.stringify(installed)).not.toContain('only readable')

  const settings = render(<CopilotAccountsSection />)
  expect(await settings.findByText(COPILOT_UNCONFIRMED_TEXT)).toBeTruthy()
  expect(settings.container.textContent).not.toContain(HOST_CAN_READ)
  expect(settings.container.textContent).not.toContain('No Copilot CLI sign-in found')
  settings.unmount()

  const usage = copilotUnconfirmedUsage(1)
  const chip = render(<ProviderSegment p={usage} display="remaining" />)
  const chipText = chip.container.textContent ?? ''
  expect(chipText).toContain(COPILOT_UNCONFIRMED_TEXT)
  expect(chipText).toContain('--')
  expect(chipText).not.toContain('%')
  expect(chipText).not.toContain('AIC')
  expect(chipText).not.toContain(HOST_CAN_READ)
  chip.unmount()

  const details = render(<ProviderPanel p={usage} />)
  const detailsText = details.container.textContent ?? ''
  expect(detailsText).toContain(COPILOT_UNCONFIRMED_TEXT)
  expect(detailsText).not.toContain('--')
  expect(detailsText).not.toContain(HOST_CAN_READ)
  expect(detailsText).not.toContain('%')
})
