// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DeepSeekCredentialsStatus } from '../../../../../../shared/agent-accounts/usage-credentials/deepseek-credentials-status'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { DeepSeekAccountsSection } from './DeepSeekAccountsSection'
import type { UsageCredentialHost } from './usage-credential-host'

const credentials = vi.hoisted((): { status: DeepSeekCredentialsStatus | null } => ({
  status: null
}))

vi.mock('./use-deepseek-credentials', () => ({
  useDeepSeekCredentials: () => ({
    status: credentials.status,
    access: 'ready',
    apiKeyDraft: '',
    setApiKeyDraft: () => {},
    credentialBusy: false,
    saveApiKey: async () => {},
    clearApiKey: async () => {}
  })
}))

const REMOTE_OWNER: RuntimeClientTarget = { kind: 'environment', environmentId: 'env-1' }

function renderSection(
  host: UsageCredentialHost,
  hostNamed: boolean,
  status: Partial<DeepSeekCredentialsStatus>
): void {
  credentials.status = {
    apiKeyConfigured: false,
    envKeyConfigured: false,
    apiKeyProtection: null,
    ...status
  }
  render(<DeepSeekAccountsSection host={host} hostNamed={hostNamed} deepseekRateLimits={null} />)
}

afterEach(() => {
  cleanup()
  credentials.status = null
})

describe('DeepSeekAccountsSection remote hints', () => {
  const cases = [
    {
      state: 'saved key',
      status: { apiKeyConfigured: true },
      noName:
        'Stored on the remote server and sent from there only to api.deepseek.com for balance checks. Takes priority over DEEPSEEK_API_KEY.',
      named:
        'Stored on build-box and sent from there only to api.deepseek.com for balance checks. Takes priority over DEEPSEEK_API_KEY.'
    },
    {
      state: 'environment key',
      status: { envKeyConfigured: true },
      noName:
        'Orca reads DEEPSEEK_API_KEY from the remote server’s environment. Save a key below to override it.',
      named:
        'Orca reads DEEPSEEK_API_KEY from build-box’s environment. Save a key below to override it.'
    },
    {
      state: 'no key',
      status: {},
      noName: 'Save a DeepSeek API key below, or set DEEPSEEK_API_KEY on the remote server.',
      named: 'Save a DeepSeek API key below, or set DEEPSEEK_API_KEY on build-box.'
    }
  ]

  it.each(cases)(
    'uses the complete no-name sentence for an unnamed remote host ($state)',
    ({ status, noName, named }) => {
      // The fallback label is localized prose, so it must never reach a {{host}} slot.
      renderSection({ owner: REMOTE_OWNER, label: 'FALLBACK-LABEL' }, false, status)

      expect(screen.getByText(noName)).toBeTruthy()
      expect(screen.queryByText(/FALLBACK-LABEL/)).toBeNull()
      expect(screen.queryByText(named)).toBeNull()
    }
  )

  it.each(cases)('keeps the named-host sentence ($state)', ({ status, noName, named }) => {
    renderSection({ owner: REMOTE_OWNER, label: 'build-box' }, true, status)

    expect(screen.getByText(named)).toBeTruthy()
    expect(screen.queryByText(noName)).toBeNull()
  })
})
