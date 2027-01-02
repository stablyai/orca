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

// Broken, a right taken back still lets a release rule be saved that never starts.
it('says nothing of now from an older answer once a read fails or the account changes', async () => {
  let account = 'maya'
  let failing = false
  let meanwhile = () => {}
  const value: ConnectorGitHubState = {
    account: { userId: '7', login: 'maya-dev' },
    defaultBotId: null,
    installations: [
      { installationId: '42', accountLogin: 'acme', repositories: null, codeAccess: 'read' }
    ],
    installUrl: 'https://github.com/apps/orca-bots'
  }
  const installations = new ConnectorGitHubInstallations({
    account: () => account,
    fetchState: async () => {
      meanwhile()
      return failing ? { ok: false, error: 'failed' } : { ok: true, value }
    }
  })
  expect((await installations.latest())?.installations[0]?.codeAccess).toBe('read')
  failing = true
  expect(await installations.latest()).toBeNull()
  // A blip still takes no bot off GitHub.
  expect(installations.ids()).toEqual(['42'])
  failing = false
  meanwhile = () => {
    account = 'raj'
  }
  expect(await installations.latest()).toBeNull()
})

// Broken, a right just taken back looks approved, and a release rule is saved that never starts.
it('refuses an answer that arrives after the answer to a later question', async () => {
  const answers: ((codeAccess?: 'read') => void)[] = []
  const installations = new ConnectorGitHubInstallations({
    account: () => 'maya',
    fetchState: () =>
      new Promise((resolve) => {
        answers.push((codeAccess) =>
          resolve({
            ok: true,
            value: {
              account: { userId: '7', login: 'maya-dev' },
              defaultBotId: null,
              installations: [
                { installationId: '42', accountLogin: 'acme', repositories: null, codeAccess }
              ],
              installUrl: 'https://github.com/apps/orca-bots'
            }
          })
        )
      })
  })
  const older = installations.latest()
  const newer = installations.latest()
  answers[1]?.()
  expect((await newer)?.installations).toMatchObject([{ installationId: '42' }])
  answers[0]?.('read')
  expect(await older).toBeNull()

  // In order, each is taken: the one asked first came first.
  const first = installations.latest()
  const second = installations.latest()
  answers[2]?.('read')
  expect((await first)?.installations[0]?.codeAccess).toBe('read')
  answers[3]?.()
  expect((await second)?.installations[0]?.codeAccess).toBeUndefined()
})
