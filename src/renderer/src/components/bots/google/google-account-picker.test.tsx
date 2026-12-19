// @vitest-environment happy-dom
import { act } from 'react'
import { cleanup, render, renderHook, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GoogleAccountPickerRow } from './GoogleAccountPicker'
import { giveBotGoogleAccount } from './give-bot-google-account'
import { useTurnOnBotGoogle } from './use-turn-on-bot-google'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'

const setBotGoogle = vi.hoisted(() => vi.fn())
const toastError = vi.hoisted(() => vi.fn())
vi.mock('./set-bot-google', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  setBotGoogle
}))
vi.mock('sonner', () => ({ toast: { error: toastError } }))

beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true))
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('a Google account row', () => {
  it('toggles from the keyboard, and Reconnect is its own control', async () => {
    const onToggle = vi.fn()
    const onReconnect = vi.fn()
    render(
      <GoogleAccountPickerRow
        account={{ email: 'me@gmail.com', status: 'reconnect', services: [], connectedAt: 0 }}
        on
        onToggle={onToggle}
        onReconnect={onReconnect}
      />
    )
    const user = userEvent.setup()
    const toggle = screen.getByRole('checkbox', { name: 'me@gmail.com' })
    const reconnect = screen.getByRole('button', { name: 'Reconnect me@gmail.com' })
    expect(toggle.contains(reconnect)).toBe(false)

    await act(async () => user.tab())
    expect(document.activeElement).toBe(toggle)
    await act(async () => user.keyboard(' '))
    expect(onToggle).toHaveBeenCalledTimes(1)

    await act(async () => user.tab())
    expect(document.activeElement).toBe(reconnect)
    await act(async () => user.keyboard('{Enter}'))
    expect(onReconnect).toHaveBeenCalledTimes(1)
    expect(onToggle).toHaveBeenCalledTimes(1)
  })
})

describe('giving an agent an account signed in or picked for it', () => {
  const bot: {
    id: string
    name: string
    hostId: 'local'
    members: []
    google: boolean
    googleAccounts?: string[]
  } = {
    id: 'scout',
    name: 'Scout',
    hostId: 'local',
    members: [],
    google: true,
    googleAccounts: ['me@work.com']
  }

  it('widens a list only through turnOn, which confirms first', async () => {
    const turnOn = vi.fn(async () => true)
    await expect(
      giveBotGoogleAccount(bot, 'me@gmail.com', turnOn, async (b) => b, ['me@work.com'])
    ).resolves.toBe('widened')
    expect(turnOn).toHaveBeenCalledWith(
      bot,
      ['me@work.com', 'me@gmail.com'],
      { on: true, accounts: ['me@work.com'] },
      ['me@work.com', 'me@gmail.com']
    )
  })

  it('turns Google on with only that account for an agent without it', async () => {
    const turnOn = vi.fn(async () => true)
    const off = { ...bot, google: false, googleAccounts: undefined }
    await expect(
      giveBotGoogleAccount(off, 'me@gmail.com', turnOn, async (b) => b, [])
    ).resolves.toBe('widened')
    expect(turnOn).toHaveBeenCalledWith(off, ['me@gmail.com'], { on: false }, ['me@gmail.com'])
  })

  it('changes nothing for an account the agent can already use', async () => {
    const turnOn = vi.fn(async () => true)
    const all = { ...bot, googleAccounts: undefined }
    await expect(
      giveBotGoogleAccount(all, 'me@gmail.com', turnOn, async (b) => b, [])
    ).resolves.toBe('had')
    await expect(
      giveBotGoogleAccount(bot, 'ME@work.com', turnOn, async (b) => b, [])
    ).resolves.toBe('had')
    expect(turnOn).not.toHaveBeenCalled()
  })

  it('reads again and confirms again once when the accounts changed meanwhile', async () => {
    const turnOn = vi
      .fn()
      .mockRejectedValueOnce(new Error('googleAccountsChanged'))
      .mockResolvedValueOnce(true)
    const readFresh = vi.fn(async (b: typeof bot) => b)
    await expect(giveBotGoogleAccount(bot, 'me@gmail.com', turnOn, readFresh, [])).resolves.toBe(
      'widened'
    )
    expect(readFresh).toHaveBeenCalledTimes(2)
    expect(turnOn).toHaveBeenCalledTimes(2)
    turnOn.mockRejectedValue(new Error('googleAccountsChanged'))
    await expect(giveBotGoogleAccount(bot, 'me@gmail.com', turnOn, readFresh, [])).resolves.toBe(
      false
    )
    expect(toastError).toHaveBeenCalledTimes(1)
  })
})

describe('granting for a bot on a paired server', () => {
  it('keeps the bot on its own host, though the host lists it as local', async () => {
    const remote: {
      id: string
      name: string
      hostId: 'local' | 'runtime:server'
      members: []
      google: boolean
      googleAccounts: string[]
    } = {
      id: 'scout',
      name: 'Scout',
      hostId: 'runtime:server',
      members: [],
      google: true,
      googleAccounts: ['a@x.com']
    }
    // The server's own listing says local; a grant from it must not run on this computer.
    const listed = async (): Promise<typeof remote> => ({ ...remote, hostId: 'local' })
    const turnOn = vi
      .fn()
      .mockRejectedValueOnce(new Error('googleAccountsChanged'))
      .mockResolvedValueOnce(true)
    await expect(giveBotGoogleAccount(remote, 'b@x.com', turnOn, listed, [])).resolves.toBe(
      'widened'
    )
    expect(turnOn).toHaveBeenCalledTimes(2)
    for (const [bot] of turnOn.mock.calls) {
      expect(bot).toMatchObject({ hostId: 'runtime:server' })
    }
  })
})

describe('granting after a sign-in', () => {
  const stale: {
    id: string
    name: string
    hostId: 'local'
    members: []
    google: boolean
    googleAccounts?: string[]
  } = {
    id: 'scout',
    name: 'Scout',
    hostId: 'local',
    members: [],
    google: true,
    googleAccounts: ['a@x.com']
  }

  it('adds the account to the list the host has now, not the one from before', async () => {
    const turnOn = vi.fn(async () => true)
    const fresh = { ...stale, googleAccounts: ['c@x.com'] }
    await expect(
      giveBotGoogleAccount(stale, 'b@x.com', turnOn, async () => fresh, [])
    ).resolves.toBe('widened')
    // Based on the fresh read: a change made since then is refused, never undone.
    expect(turnOn).toHaveBeenCalledWith(
      fresh,
      ['c@x.com', 'b@x.com'],
      { on: true, accounts: ['c@x.com'] },
      ['b@x.com']
    )
  })

  it('grants nothing when the host’s current list cannot be confirmed', async () => {
    const turnOn = vi.fn(async () => true)
    const unconfirmed = async (): Promise<typeof stale> => {
      throw new Error('host offline')
    }
    await expect(giveBotGoogleAccount(stale, 'b@x.com', turnOn, unconfirmed, [])).resolves.toBe(
      false
    )
    const off = { ...stale, google: false, googleAccounts: undefined }
    await expect(giveBotGoogleAccount(off, 'b@x.com', turnOn, unconfirmed, [])).resolves.toBe(false)
    expect(setBotGoogle).not.toHaveBeenCalled()
    expect(turnOn).not.toHaveBeenCalled()
    expect(toastError).toHaveBeenCalledTimes(2)
  })
})

describe('turning Google on for an agent', () => {
  it('sends the askers it was confirmed for, so the host refuses if they changed', async () => {
    const { result } = renderHook(() => useTurnOnBotGoogle(), {
      wrapper: ConfirmationDialogProvider
    })
    const bot = { id: 'scout', name: 'Scout', hostId: 'local' as const, members: [] }
    await act(async () => {
      await expect(
        result.current(bot, ['me@gmail.com'], { on: false }, ['me@gmail.com'])
      ).resolves.toBe(true)
    })
    // What the caller read goes along, so a change made while confirming is refused.
    expect(setBotGoogle).toHaveBeenCalledWith(bot, true, {
      accounts: ['me@gmail.com'],
      confirmedAskers: [],
      basedOn: { on: false },
      shownAccounts: ['me@gmail.com']
    })
  })

  it('confirms adding an account when someone else can ask the agent', async () => {
    const { result } = renderHook(() => useTurnOnBotGoogle(), {
      wrapper: ConfirmationDialogProvider
    })
    const shared = {
      id: 'scout',
      name: 'Scout',
      hostId: 'local' as const,
      google: true,
      members: [{ id: 'U2', name: 'Nora', source: 'slack' as const }]
    }
    let saved: Promise<boolean> | undefined
    act(() => {
      saved = result.current(shared, ['a@x.com', 'b@x.com'], { on: true, accounts: ['a@x.com'] })
    })
    expect(setBotGoogle).not.toHaveBeenCalled()
    // It names the account it would now reach.
    expect(await screen.findByText('Let Scout use b@x.com?')).toBeTruthy()
    await userEvent.click(await screen.findByRole('button', { name: 'Allow' }))
    await act(async () => {
      await expect(saved).resolves.toBe(true)
    })
    expect(setBotGoogle).toHaveBeenCalledWith(
      shared,
      true,
      expect.objectContaining({
        accounts: ['a@x.com', 'b@x.com'],
        confirmedAskers: [expect.stringContaining('U2')]
      })
    )
  })
})
