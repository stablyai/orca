// @vitest-environment happy-dom
import { act, cleanup, fireEvent, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeBot } from '../../automations/automations-page-fixtures'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { toast } from 'sonner'
import { useBotTeamShareList } from './use-bot-team-share-list'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

// Turning the team off closes its people's workspaces, with what runs in them.
it('takes the bot from a team at work only after a yes', async () => {
  const everyone = {
    orgId: 'org-1',
    ownerId: 'usr-1',
    teamName: 'Northwind Labs',
    on: true,
    readable: true,
    leftOut: 0,
    paused: false,
    roles: { 'team-1-ben': 'member' },
    askAgain: []
  }
  const switched: unknown[] = []
  const call = async ({ method, params }: { method: string; params?: { on?: boolean } }) => {
    if (method !== 'bots.teamShares.everyone') {
      return { ok: false, error: { code: 'runtime_error', message: method } }
    }
    if (params?.on !== undefined) {
      switched.push(params.on)
    }
    return { ok: true, result: { everyone } }
  }
  vi.stubGlobal('api', { ...window.api, runtime: { call } })
  const bot = makeBot({
    shares: [
      {
        kind: 'account',
        shareId: 'team-1-ben',
        accountId: 'ben',
        name: 'Ben Park',
        email: 'ben@example.com',
        addedAt: 1,
        acceptedAt: 2
      }
    ]
  })
  const { result } = renderHook(() => useBotTeamShareList(bot), {
    wrapper: ConfirmationDialogProvider
  })
  await waitFor(() => expect(result.current.everyone?.on).toBe(true))

  // A double click asks once.
  act(() => {
    result.current.everyone?.onSwitch(false)
    result.current.everyone?.onSwitch(false)
  })
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(switched).toEqual([])

  act(() => result.current.everyone?.onSwitch(false))
  fireEvent.click(await screen.findByRole('button', { name: 'Turn off' }))
  await waitFor(() => expect(switched).toEqual([false]))
})

it('says under the picks why they weren’t added, and for a row in a message', async () => {
  const words = 'Your team only shares bots with its members.'
  const error = {
    code: 'runtime_error',
    message: words,
    data: { botFailure: { code: 'shareOutsideTeam' } }
  }
  vi.stubGlobal('api', { ...window.api, runtime: { call: async () => ({ ok: false, error }) } })
  const said = vi.spyOn(toast, 'error').mockReturnValue('')
  const bot = makeBot({
    shares: [{ kind: 'invite', shareId: 'zoe', email: 'zoe@example.com', addedAt: 1 }]
  })
  const { result } = renderHook(() => useBotTeamShareList(bot, { asksInPlace: true }), {
    wrapper: ConfirmationDialogProvider
  })
  const lee = { kind: 'invite' as const, key: 'lee@example.com', email: 'lee@example.com' }
  act(() => result.current.onStage(lee))
  act(() => void result.current.onShare())
  await act(async () => result.current.answerGive(true))
  await waitFor(() => expect(result.current.refusal).toBe(words))
  expect(said).not.toHaveBeenCalled()
  act(() => result.current.onUnstage(lee))
  expect(result.current.refusal).toBeUndefined()

  act(() => result.current.onResend(result.current.people[0]!))
  await waitFor(() => expect(said).toHaveBeenCalledWith(words))
  expect(result.current.refusal).toBeUndefined()
})
