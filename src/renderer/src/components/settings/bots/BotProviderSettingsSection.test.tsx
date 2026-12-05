// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import type { ProviderConfigPublicView } from '../../../../../shared/bots/bot-provider-types'
import { BotProviderSettingsSection } from './BotProviderSettingsSection'

const PROVIDERS: ProviderConfigPublicView[] = [
  {
    id: 'prov-a',
    displayName: 'Provider A',
    adapter: 'claude',
    protocol: 'anthropic-messages',
    credentialRef: 'cred-a',
    configVersion: 1,
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
    hasCredential: true,
    credentialProtection: 'os-keychain',
    needsReverification: false
  },
  {
    id: 'prov-b',
    displayName: 'Provider B',
    adapter: 'claude',
    protocol: 'anthropic-messages',
    credentialRef: 'cred-b',
    configVersion: 1,
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
    hasCredential: true,
    credentialProtection: 'os-keychain',
    needsReverification: false
  }
]

vi.mock('@/lib/bot-providers', () => ({
  listBotProviders: vi.fn(async () => PROVIDERS),
  createBotProvider: vi.fn(),
  deleteBotProvider: vi.fn(),
  deleteBotProviderCredential: vi.fn(),
  setBotProviderCredential: vi.fn(),
  testBotProvider: vi.fn(),
  updateBotProvider: vi.fn()
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function makeBot(execution?: Bot['execution']): Bot {
  return {
    id: 'bot-settings-1',
    name: 'Settings Bot',
    hostId: 'local',
    folder: 'settings-bot',
    folderWorkspaceId: 'fw-settings-1',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    ...(execution ? { execution } : {}),
    createdAt: 1700000000000,
    updatedAt: 1700000000000
  }
}

describe('BotProviderSettingsSection', () => {
  it('preserves the existing bound provider when clicking the already-selected Independent API Provider option', async () => {
    const update = vi.fn(async () => null)
    render(
      <BotProviderSettingsSection
        bot={makeBot({ authMode: 'provider', providerId: 'prov-b' })}
        update={update}
      />
    )

    await waitFor(() => expect(screen.getByText('Provider B')).toBeTruthy())

    const independentRadio = screen.getByRole('radio', { name: /Independent API Provider/i })
    expect(independentRadio.getAttribute('aria-checked')).toBe('true')

    fireEvent.click(independentRadio)
    await Promise.resolve()

    expect(update).not.toHaveBeenCalled()
  })

  it('selects the first compatible provider when switching from host default to Independent API Provider', async () => {
    const update = vi.fn(async () => null)
    render(<BotProviderSettingsSection bot={makeBot()} update={update} />)

    await waitFor(() => expect(screen.getByText('Provider A')).toBeTruthy())

    const independentRadio = screen.getByRole('radio', { name: /Independent API Provider/i })
    expect(independentRadio.getAttribute('aria-checked')).toBe('false')

    fireEvent.click(independentRadio)

    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({
        execution: { authMode: 'provider', providerId: 'prov-a' }
      })
    )
  })
})
