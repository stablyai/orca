import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { selectNextHostAccount } from '../../../providers/accounts/next-account-resolution'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { installClaudeProfileRouter } from '../routing/claude-profile-installed-router'
import { ClaudeProfileRouter } from '../routing/claude-profile-router'
import { provisionClaudeAccountProfile } from './claude-profile-setup'

it('adopts saved file-backed logins and shares history with the next account', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-legacy-claude-'))
  const userHome = join(root, 'user')
  const settings = getDefaultSettings(root)
  const legacy = (id: string) => join(root, 'claude-accounts', id, 'auth')
  const home = (id: string) => join(root, 'claude-profiles', id, 'home')
  const credentials = JSON.stringify({ claudeAiOauth: { accessToken: 'fixture-only' } })
  const now = 1_800_000_000_000
  settings.agentStatusHooksEnabled = false
  settings.activeClaudeManagedAccountId = 'first'
  settings.claudeManagedAccounts = ['first', 'second'].map((id) => ({
    id,
    email: `${id}@example.test`,
    managedAuthPath: legacy(id),
    authMethod: 'subscription-oauth',
    createdAt: now,
    updatedAt: now,
    lastAuthenticatedAt: now
  }))
  const router = new ClaudeProfileRouter({
    getSettings: () => settings,
    dataRoot: root,
    userHome,
    env: {},
    runSetup: (job) => provisionClaudeAccountProfile({ ...job, installHooks: null })
  })
  try {
    for (const { id, email } of settings.claudeManagedAccounts) {
      await mkdir(join(legacy(id), 'projects', 'fixture'), { recursive: true })
      await writeFile(join(legacy(id), '.credentials.json'), credentials)
      await writeFile(
        join(legacy(id), '.claude.json'),
        JSON.stringify({ oauthAccount: { emailAddress: email } })
      )
      await writeFile(join(legacy(id), 'projects', 'fixture', `${id}.jsonl`), '{}\n')
    }

    installClaudeProfileRouter(router)
    const publication = router.publish()
    const next = await selectNextHostAccount({
      provider: 'claude',
      settings,
      observations: undefined,
      cooldowns: undefined,
      launchEnv: {},
      activeAccount: { id: 'first', home: legacy('first') },
      affectedChats: [
        {
          record: agentSessionRecordFixture({
            sessionId: 'stopped-chat',
            accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: legacy('first') }
          }),
          transcriptPath: join(legacy('first'), 'projects', 'fixture', 'first.jsonl')
        }
      ],
      now
    })
    await publication
    expect((await router.prepareLaunch()).configDir).toBe(legacy('first'))
    expect(await router.prepareAccount('second')).toBe(legacy('second'))
    for (const { id } of settings.claudeManagedAccounts) {
      expect((await lstat(legacy(id))).isDirectory()).toBe(true)
      await expect(lstat(home(id))).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await realpath(join(legacy(id), 'projects'))).toBe(
        await realpath(join(userHome, '.claude', 'projects'))
      )
      expect(await readFile(join(legacy(id), '.credentials.json'), 'utf8')).toBe(credentials)
      expect(
        await readFile(join(legacy('second'), 'projects', 'fixture', `${id}.jsonl`), 'utf8')
      ).toBe('{}\n')
    }
    expect(next).toEqual({ id: 'second', label: 'second@example.test' })
  } finally {
    installClaudeProfileRouter(undefined)
    await rm(root, { recursive: true, force: true })
  }
})
