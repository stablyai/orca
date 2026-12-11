// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TranslationScopeContext, type Translate } from '@/i18n/use-translate'
import type { Bot, BotMember } from '../../../../shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { BotWhoCanAskService } from './BotWhoCanAskList'

const updateBot = vi.fn()
vi.mock('@/lib/bot-catalog', () => ({ updateBot: (...args: unknown[]) => updateBot(...args) }))
vi.mock('@/lib/bot-access-requests', () => ({
  decideAccessRequest: vi.fn(),
  takeAccessReview: () => null,
  useAccessRequests: () => [],
  useAccessReview: () => null
}))
vi.mock('@/lib/bot-host-orca-account', () => ({ useBotHostOnOwnAccount: () => true }))
vi.mock('./bot-access-confirm', () => ({ useConfirmBotAccess: () => async () => true }))
vi.mock('./orca-cloud-signed-out', () => ({ useOrcaCloudSignedOut: () => false }))
vi.mock('./use-bot-host-label', () => ({ useBotHostLabel: () => null }))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

const { useBotWhoCanAsk } = await import('./use-bot-who-can-ask')

// A language as the provider hands it out: a new translator identity per language, as in the app.
const fill = (text: string, values?: unknown): string => {
  const entries =
    typeof values === 'object' && values !== null ? new Map(Object.entries(values)) : null
  return text.replace(/\{\{(\w+)\}\}/g, (match, name: string) =>
    entries?.has(name) ? String(entries.get(name)) : match
  )
}
const language = (table: Record<string, string>): { t: Translate; intlLocale: string } => ({
  t: (key, fallback, options) => fill(table[key] ?? fallback, options),
  intlLocale: 'x'
})
const ENGLISH = language({})
const GERMAN = language({
  'bots.whoCanAsk.addFailed': '{{names}} konnte nicht hinzugefügt werden.',
  'bots.people.guestSuffix': ' (Gast)',
  'bots.whoCanAsk.fullBot':
    'Niemand wurde hinzugefügt: Mit {{names}} würde das Limit von {{count}} Personen pro Bot überschritten.'
})
const RUSSIAN = language({
  'bots.whoCanAsk.addFailed': 'Не удалось добавить {{names}}.',
  'bots.people.guestSuffix': ' (гость)'
})

const bot: Bot = {
  id: 'b1',
  name: 'Scout',
  hostId: LOCAL_EXECUTION_HOST_ID,
  folder: 'scout',
  folderWorkspaceId: 'folder-b1',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: null,
  createdAt: 0,
  updatedAt: 0
}
const service: BotWhoCanAskService = {
  listed: (members: readonly BotMember[]) => [...members],
  stamp: { source: 'slack', workspaceId: 'T1' },
  max: 50,
  search: async () => ({ ok: true, value: { members: [], complete: true } }),
  errorMessage: (code: string) => code,
  searchPlaceholder: 'Search',
  peopleHeading: 'People',
  noMatch: () => ({ title: 'No match', detail: '' }),
  ownerId: null,
  ownerName: null,
  kind: 'slack',
  connector: 'Slack',
  workspace: 'Acme',
  outsiders: 'Only listed people',
  notYet: 'Not connected'
}
const kelvin: BotMember = {
  id: 'U1',
  name: 'Kelvin (guest)',
  standing: 'guest',
  plainName: 'Kelvin'
}

function harness() {
  let scope = GERMAN
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(TranslationScopeContext.Provider, { value: scope }, children)
  const hook = renderHook(() => useBotWhoCanAsk(bot, service), { wrapper })
  return {
    hook,
    switchTo(next: typeof GERMAN) {
      scope = next
      hook.rerender()
    }
  }
}

afterEach(() => {
  cleanup()
  updateBot.mockReset()
})

const message = (save: { kind: string; message?: string }) =>
  save.kind === 'failed' ? save.message : undefined

describe('useBotWhoCanAsk: a failed save follows the language shown now', () => {
  it('rewords a failed add after a language change and after Try again', async () => {
    updateBot.mockRejectedValue(new Error('offline'))
    const { hook, switchTo } = harness()
    await act(async () => {
      await hook.result.current.add([kelvin])
    })
    expect(message(hook.result.current.save)).toBe('Kelvin (Gast) konnte nicht hinzugefügt werden.')
    switchTo(RUSSIAN)
    expect(message(hook.result.current.save)).toBe('Не удалось добавить Kelvin (гость).')
    const retry = hook.result.current.save.kind === 'failed' ? hook.result.current.save.retry : null
    await act(async () => {
      retry?.()
      await Promise.resolve()
    })
    expect(updateBot).toHaveBeenCalledTimes(2)
    expect(message(hook.result.current.save)).toBe('Не удалось добавить Kelvin (гость).')
    switchTo(ENGLISH)
    expect(message(hook.result.current.save)).toBe('Couldn’t add Kelvin (guest).')
  })

  it('words a full list from the refused people a newer host sends, in the language shown now', async () => {
    const full = {
      scope: 'bot',
      limit: 200,
      names: ['Kelvin (guest)'],
      people: [{ id: 'U1', name: 'Kelvin (guest)', standing: 'guest', plainName: 'Kelvin' }]
    }
    updateBot.mockRejectedValue(new Error(`bot_members_full:${JSON.stringify(full)}`))
    const { hook, switchTo } = harness()
    await act(async () => {
      await hook.result.current.add([kelvin])
    })
    expect(message(hook.result.current.save)).toBe(
      'Niemand wurde hinzugefügt: Mit Kelvin (Gast) würde das Limit von 200 Personen pro Bot überschritten.'
    )
    switchTo(ENGLISH)
    expect(message(hook.result.current.save)).toBe(
      'Nobody was added: Kelvin (guest) would go past the 200 people a bot can have.'
    )
  })

  it('clears the failure once Try again saves', async () => {
    updateBot.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined)
    const { hook } = harness()
    await act(async () => {
      await hook.result.current.add([kelvin])
    })
    expect(hook.result.current.save.kind).toBe('failed')
    const retry = hook.result.current.save.kind === 'failed' ? hook.result.current.save.retry : null
    await act(async () => {
      retry?.()
      await Promise.resolve()
    })
    expect(hook.result.current.save.kind).toBe('idle')
  })
})
