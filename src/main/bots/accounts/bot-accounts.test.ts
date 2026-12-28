import { expect, it } from 'vitest'
import { BotAccountsSchema } from '#shared/bots/settings/bot-accounts'
import type { AgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { SavedAccountProviders } from '../../saved-accounts/saved-account-providers'
import { changedBotAccounts, namedBotAccounts } from './bot-account-choices'
import { BotSessionAccounts, type BotSessionAccountSources } from './bot-session-accounts'

const home = (id: string): AgentSessionAccountHome => ({
  variable: 'ACME_HOME',
  path: `/acme/${id}`
})

/** A provider no Orca code knows, as one added later is: only its registry entry exists. */
function acme(signedOut: ReadonlySet<string>): SavedAccountProviders {
  return {
    acme: {
      label: 'Acme',
      agents: ['acme-cli'],
      sessions: {
        moves: 'next-start',
        accounts: () =>
          ['one', 'two'].map((id) => ({
            id,
            label: `${id}@example.com`,
            names: [`${id}@example.com`],
            ...(signedOut.has(id) ? { unavailable: 'signed-out' as const } : {})
          })),
        home: async (id) => home(id)
      }
    }
  }
}

// Guards against starting a bot, or a worker below it, on another account than its owner chose.
it('runs a bot and its workers on a later provider’s account from its registry entry alone', async () => {
  const signedOut = new Set<string>()
  const providers = acme(signedOut)
  const host = { settings: () => ({}), launchEnv: () => ({}) }
  const saved = changedBotAccounts(
    undefined,
    { provider: 'acme', account: 'TWO@example.com' },
    host,
    providers
  )
  expect(saved).toEqual({ acme: 'two' })
  expect(namedBotAccounts(saved, host, providers)).toEqual([
    { provider: 'acme', account: 'two@example.com' }
  ])

  const accounts = BotAccountsSchema.parse(JSON.parse(JSON.stringify(saved)))
  const dispatch = (id: string, creator: string) => ({
    id,
    creator_orca_session_id: creator,
    creator_pane_key: null,
    creator_dispatch_id: null
  })
  const workers = new Map([
    ['worker', dispatch('d1', 'home-chat')],
    ['workers-worker', dispatch('d2', 'worker')],
    ['orphan', dispatch('d3', 'deleted-chat')]
  ])
  const workspaces = new Map([
    ['home-chat', 'folder:bot-home'],
    ['worker', 'repo::/w1'],
    ['workers-worker', 'repo::/w2'],
    ['orphan', 'repo::/w3'],
    ['own-chat', 'repo::/w1']
  ])
  const sources: BotSessionAccountSources = {
    bots: () => [
      { id: 'bot', name: 'Bot', folderWorkspaceId: 'bot-home', accounts },
      { id: 'other', name: 'Other', folderWorkspaceId: 'other-home' }
    ],
    accounts: host,
    providers,
    groupSeatBotId: () => undefined,
    chatRoot: (id) => id,
    workspaceOfSession: (id) => workspaces.get(id),
    dispatchOfWorker: (id) => workers.get(id),
    dispatchById: () => undefined
  }
  const accountOf = async (sessionId: string, provider = 'acme-cli', from = sources) => {
    const location = { workspaceId: workspaces.get(sessionId)!, wslDistro: null }
    const chosen = await new BotSessionAccounts(from).resolve({ sessionId, provider, location })
    return chosen && { accountId: chosen.accountId, home: chosen.home }
  }
  const two = { accountId: 'two', home: { variable: 'ACME_HOME', path: '/acme/two' } }
  await expect(accountOf('home-chat')).resolves.toEqual(two)
  await expect(accountOf('worker')).resolves.toEqual(two)
  await expect(accountOf('workers-worker')).resolves.toEqual(two)
  await expect(accountOf('own-chat')).resolves.toBeNull()
  await expect(accountOf('home-chat', 'codex')).resolves.toBeNull()
  await expect(accountOf('orphan')).rejects.toThrow("can't tell which bot started this chat")

  signedOut.add('two')
  await expect(accountOf('workers-worker')).rejects.toThrow('two@example.com, is signed out')

  // An Orca without the provider keeps the choice and never starts its agent on another account.
  await expect(
    accountOf('home-chat', 'acme-cli', { ...sources, providers: undefined })
  ).rejects.toThrow('Update Orca on this computer')
})
