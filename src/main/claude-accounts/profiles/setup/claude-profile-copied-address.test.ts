import * as publication from '../../../plugins/installation/plugin-atomic-file-write'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { describeClaudeProfile, prepareClaudeProfileDirectory } from '../claude-profile-paths'
import { ClaudeProfileRouter } from '../routing/claude-profile-router'
import { provisionClaudeAccountProfile } from './claude-profile-setup'
const address = 'http://127.0.0.1:8099'
function fixture() {
  const dataRoot = mkdtempSync(join(tmpdir(), 'address-'))
  const userHome = join(dataRoot, 'user')
  const profile = describeClaudeProfile(dataRoot, 'saved', {
    runtime: 'host',
    executionHostId: 'local'
  })
  const file = join(profile.home, 'settings.json')
  const marker = join(dirname(profile.home), 'address-checked.json')
  mkdirSync(join(userHome, '.claude'), { recursive: true })
  prepareClaudeProfileDirectory(dataRoot, profile, userHome)()
  writeFileSync(join(dirname(marker), 'settings-sync.json'), '{}')
  const write = (env = {}) =>
    writeFileSync(file, JSON.stringify({ env: { ANTHROPIC_BASE_URL: address, ...env } }))
  write()
  const read = () => JSON.parse(readFileSync(file, 'utf8')).env.ANTHROPIC_BASE_URL
  return { selected: 'saved', defaults: {}, dataRoot, userHome, profile, file, marker, write, read }
}

let f: ReturnType<typeof fixture>
beforeEach(() => {
  f = fixture()
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(f.dataRoot, { recursive: true, force: true })
})

function launchRouter(
  env: NodeJS.ProcessEnv = {},
  runSetup: NonNullable<ConstructorParameters<typeof ClaudeProfileRouter>[0]['runSetup']> = async (
    job
  ) => provisionClaudeAccountProfile({ ...job, installHooks: null })
) {
  return new ClaudeProfileRouter({
    dataRoot: f.dataRoot,
    userHome: f.userHome,
    env,
    getSettings: () => ({
      claudeManagedAccounts: [
        {
          id: 'saved',
          email: 'saved@example.invalid',
          managedAuthPath: f.profile.home,
          managedAuthRuntime: 'host',
          authMethod: 'subscription-oauth',
          createdAt: 1,
          updatedAt: 1,
          lastAuthenticatedAt: 1
        }
      ],
      activeClaudeManagedAccountId: f.selected,
      agentDefaultEnv: { claude: f.defaults },
      disabledTuiAgents: [],
      agentStatusHooksEnabled: false
    }),
    runSetup
  })
}

it.each([false, true])('finishes an interrupted update after restart (%s)', async (emptied) => {
  const pending = join(dirname(f.marker), 'address-pending.json')
  writeFileSync(pending, JSON.stringify({ address, source: 'settings.json' }))
  if (emptied) {
    f.write({ ANTHROPIC_BASE_URL: '' })
  }
  await launchRouter().prepareLaunch()
  expect(f.read()).toBe('')
  expect(JSON.parse(readFileSync(f.marker, 'utf8')).address).toBe(address)
})

function pauseSave() {
  const entered = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  let writes = 0
  const write = publication.writePluginFileAtomically
  vi.spyOn(publication, 'writePluginFileAtomically').mockImplementation(
    async (file, contents, options) => {
      if (file === f.file) {
        writes++
        entered.resolve()
        await resume.promise
      }
      await write(file, contents, options)
    }
  )
  return { entered: entered.promise, resume: resume.resolve, writes: () => writes }
}

it('shares one update across startup and concurrent launches before sync', async () => {
  const pause = pauseSave()
  const observed: string[] = []
  const router = launchRouter({}, async (job) => {
    observed.push(f.read())
    return provisionClaudeAccountProfile({ ...job, installHooks: null })
  })
  router.publish()
  const launches = Array.from({ length: 100 }, () => router.prepareLaunch())
  await pause.entered
  expect(observed).toEqual([])
  expect(router.terminalEnv().CLAUDE_CONFIG_DIR).toBe(f.profile.home)
  pause.resume()
  await Promise.all(launches)
  expect(new Set(observed)).toEqual(new Set(['']))
  expect(pause.writes()).toBe(1)
})

const pair = { ANTHROPIC_BASE_URL: address, ANTHROPIC_AUTH_TOKEN: 'default-fake' }
const settings = () => JSON.parse(readFileSync(f.file, 'utf8'))
const copyFromDefault = (value: object) => {
  for (const file of [join(f.userHome, '.claude', 'settings.json'), f.file]) {
    writeFileSync(file, JSON.stringify(value))
  }
  // The address check already ran while the copied key was there.
  writeFileSync(f.marker, '{}')
}

it('drops a copied key together with its address, once', async () => {
  const kept = { forceLoginOrgUUID: 'same-org', env: { AWS_PROFILE: 'tools' } }
  copyFromDefault({ ...kept, apiKeyHelper: 'print-key', env: { ...kept.env, ...pair } })
  await launchRouter().prepareLaunch()
  expect(settings()).toEqual(kept)

  f.write(pair)
  await launchRouter().prepareLaunch()
  expect(settings().env).toEqual(pair)
})

const key = { ANTHROPIC_AUTH_TOKEN: 'default-fake' }
const gateway = { ANTHROPIC_BASE_URL: address }
it.each([
  ['the account has its own key', { ...pair, ANTHROPIC_AUTH_TOKEN: 'account-fake' }, {}, {}],
  ['the shell sets the address', key, gateway, {}],
  ['the older account state sets the address', key, {}, gateway]
])('never splits a key from its address when %s', async (_case, env, shell, state) => {
  copyFromDefault({ env: pair })
  writeFileSync(f.file, JSON.stringify({ env }))
  writeFileSync(join(f.profile.home, '.config.json'), JSON.stringify({ env: state }))
  await launchRouter(shell).prepareLaunch()
  expect(settings().env).toEqual(env)
})
