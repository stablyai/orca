// Nothing else reads the state where no bot answers on GitHub, and git then refuses every commit there.
import { expect, it } from 'vitest'
import type { ConnectorGitHubState } from '#shared/connector-bot-github-contract'
import { ConnectorGitHubInstallations } from './connector-github-installations'

it("asks for the app's name by itself, never waits, and never gives it to another account", async () => {
  let account = 'maya'
  let now = 0
  let asked = 0
  let login = 'orca-bots[bot]'
  const installations = new ConnectorGitHubInstallations({
    account: () => account,
    now: () => now,
    fetchState: async () => {
      asked += 1
      const value: ConnectorGitHubState = {
        account: null,
        defaultBotId: null,
        installations: [],
        installUrl: 'https://github.com/apps/orca-bots',
        app: { login, userId: '7' }
      }
      return { ok: true, value }
    }
  })
  const answered = () => new Promise((resolve) => setImmediate(resolve))

  expect(installations.appUser()).toBeNull()
  await answered()
  expect(installations.appUser()).toEqual({ login: 'orca-bots[bot]', userId: '7' })
  expect(asked).toBe(1)

  login = 'renamed[bot]'
  now = 11 * 60_000
  expect(installations.appUser()?.login).toBe('orca-bots[bot]')
  await answered()
  expect(installations.appUser()?.login).toBe('renamed[bot]')

  account = 'raj'
  expect(installations.appUser()).toBeNull()
})
