import { describe, expect, it } from 'vitest'
import { botCodexAccountChoice } from './bot-codex-account-choice'

const account = (id: string, managedHomeRuntime?: 'host' | 'wsl') => ({
  id,
  email: `${id}@example.test`,
  ...(managedHomeRuntime ? { managedHomeRuntime } : {}),
  createdAt: 0,
  updatedAt: 0,
  lastAuthenticatedAt: 0
})

describe('botCodexAccountChoice', () => {
  it('never calls an assigned account removed when the account list failed to load', () => {
    expect(botCodexAccountChoice('failed', 'account-a')).toEqual({ kind: 'unavailable' })
  })

  it('calls the assigned account removed only when a loaded list lacks it', () => {
    expect(botCodexAccountChoice([account('account-b')], 'account-a')).toMatchObject({
      kind: 'ready',
      missing: true
    })
    expect(botCodexAccountChoice([account('account-a')], 'account-a')).toMatchObject({
      kind: 'ready',
      missing: false
    })
  })

  it('offers only host accounts', () => {
    const choice = botCodexAccountChoice(
      [account('host-a', 'host'), account('wsl-b', 'wsl')],
      undefined
    )
    expect(choice.kind === 'ready' && choice.accounts.map(({ id }) => id)).toEqual(['host-a'])
  })
})
