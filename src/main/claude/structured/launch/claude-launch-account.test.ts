import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import {
  claudeProfileMarkerPath,
  describeClaudeProfile
} from '../../../claude-accounts/profiles/claude-profile-paths'
import { claudeAccountRecipeSchema } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import { CLAUDE_PROFILE_POINTER_ENV } from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import { ORCAD_WSL_HOST_ENV } from '../../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import {
  claudeLaunchAccountFor,
  followsDesktopClaudeSelection,
  prepareClaudeLaunchAccount,
  withClaudeLaunchAccountPin
} from './claude-launch-account'
import { claudeLaunchResumesTranscript } from './claude-structured-launch-home'

let root: string

const account = (id: string) => ({
  id,
  email: `${id}@example.com`,
  managedAuthPath: join(root, id),
  authMethod: 'subscription-oauth' as const,
  createdAt: 1,
  updatedAt: 1,
  lastAuthenticatedAt: 1
})

function makeRouter(selected: string): ClaudeProfileRouter {
  return new ClaudeProfileRouter({
    dataRoot: root,
    userHome: join(root, 'home'),
    env: {},
    getSettings: () => ({
      claudeManagedAccounts: [account('a1'), account('a2')],
      activeClaudeManagedAccountId: selected,
      activeClaudeManagedAccountIdsByRuntime: { host: selected, wsl: {} },
      agentStatusHooksEnabled: false,
      disabledTuiAgents: []
    }),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the router only reads the outcome
    runSetup: async () => ({ outcome: 'prepared', warnings: [] }) as never
  })
}

function prepareFolder(id: string): void {
  const profile = describeClaudeProfile(root, id, { executionHostId: 'local', runtime: 'host' })
  mkdirSync(profile.home, { recursive: true })
  writeFileSync(claudeProfileMarkerPath(profile), '{}')
}

describe('prepareClaudeLaunchAccount records who chose the account', () => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'claude-launch-account-'))
    prepareFolder('a1')
    prepareFolder('a2')
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('records the account and its source when one was requested', async () => {
    const recipe = await prepareClaudeLaunchAccount(
      makeRouter('a2'),
      {},
      join(root, 'record'),
      false,
      { kind: 'managed', accountId: 'a1', source: 'plugin' }
    )
    expect(recipe).toMatchObject({ route: 'managed', accountId: 'a1', source: 'plugin' })
    expect(claudeAccountRecipeSchema.parse(recipe)).toEqual(recipe)
  })

  it('records host when nothing was requested', async () => {
    const recipe = await prepareClaudeLaunchAccount(makeRouter('a2'), {}, join(root, 'record'))
    expect(recipe).toMatchObject({ route: 'managed', accountId: 'a2', source: 'host' })
  })
})

describe('claudeLaunchAccountFor with no router installed', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the launch history is read
  const record = { providerHandleChain: [] } as never
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the launch history is read
  const resumed = { providerHandleChain: [{ handle: 'h' }] } as never

  it('asks the resolver and refuses an explicit account that cannot be resolved', async () => {
    await expect(
      claudeLaunchAccountFor(
        undefined,
        async () => {
          throw new Error('The plugin account "gone" matches no saved account')
        },
        record
      )
    ).rejects.toThrow(/matches no saved account/)
  })

  it('does not ask the resolver again once the chat has started: a resume follows the host', async () => {
    let asked = 0
    const account = await claudeLaunchAccountFor(
      undefined,
      async () => {
        asked += 1
        return { kind: 'managed', accountId: 'a1', source: 'plugin' }
      },
      resumed
    )
    expect(asked).toBe(0)
    expect(await account.prepare({}, join('/', 'record'))).toMatchObject({ source: 'host' })
  })

  it('refuses a resolved account it has no router to apply', async () => {
    await expect(
      claudeLaunchAccountFor(
        undefined,
        async () => ({ kind: 'managed', accountId: 'a1', source: 'plugin' }),
        record
      )
    ).rejects.toThrow(/no Claude account router/)
  })
})

describe('Claude chat resume on a desktop-managed WSL host', () => {
  const savedHome = '/home/wsl/.local/share/orca/claude-profiles/previous/home'
  const managedHome = '/home/wsl/.local/share/orca/claude-profiles/selected/home'
  const systemHome = join(homedir(), '.claude')

  it('uses the desktop selection for both the probe and the restart', async () => {
    const managed = { CLAUDE_CONFIG_DIR: managedHome }
    expect((await prepareClaudeLaunchAccount(undefined, managed, savedHome, true)).home).toBe(
      managedHome
    )

    expect((await prepareClaudeLaunchAccount(undefined, {}, savedHome, true)).home).toBe(systemHome)
    expect(await withClaudeLaunchAccountPin(undefined, {}, savedHome, true)).toEqual({})
    expect((await prepareClaudeLaunchAccount(undefined, {}, savedHome)).home).toBe(savedHome)
  })

  it('keeps the saved account unless a WSL host received the desktop selection', async () => {
    const pointer = { [CLAUDE_PROFILE_POINTER_ENV]: '~/.orca/claude-profile' }
    const wslHost = { [ORCAD_WSL_HOST_ENV]: '1', WSL_DISTRO_NAME: 'Ubuntu' }
    const launchHome = async (...gate: Parameters<typeof followsDesktopClaudeSelection>) =>
      (
        await prepareClaudeLaunchAccount(
          undefined,
          {},
          savedHome,
          await followsDesktopClaudeSelection(...gate)
        )
      ).home

    expect(await launchHome(pointer, wslHost, 'linux')).toBe(systemHome)
    expect(await launchHome(undefined, wslHost, 'linux')).toBe(savedHome)
    expect(await launchHome(pointer, { WSL_DISTRO_NAME: 'Ubuntu' }, 'linux')).toBe(savedHome)
    expect(await launchHome(pointer, wslHost, 'win32')).toBe(savedHome)
  })

  it.each(['last-message', null])(
    'resumes shared history and refuses history available only under the previous account (leaf %s)',
    async (leafUuid) => {
      const input = {
        router: undefined,
        leafUuid,
        providerSessionId: 'existing-chat',
        claudeConfigDir: systemHome,
        recordHome: savedHome,
        followDesktopSelection: true
      }
      await expect(
        claudeLaunchResumesTranscript({
          ...input,
          hasTranscript: async ({ claudeConfigDir }) => claudeConfigDir === systemHome
        })
      ).resolves.toBe(true)
      await expect(
        claudeLaunchResumesTranscript({
          ...input,
          hasTranscript: async ({ claudeConfigDir }) => claudeConfigDir === savedHome
        })
      ).rejects.toThrow('claude transcript is not in the selected account')
    }
  )
})

describe('prepareClaudeLaunchAccount records the config dir the child gets', () => {
  it('records a custom System home that the launch env does not name', async () => {
    const custom = '/custom-system'
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only prepareLaunch is read
    const router = {
      prepareLaunch: async () => ({ provenance: 'system', configDir: custom, envPatch: {} })
    } as never
    const recipe = await prepareClaudeLaunchAccount(router, {}, '/saved', false, {
      kind: 'system',
      source: 'plugin'
    })
    expect(recipe).toMatchObject({ route: 'system', home: custom, configDir: custom })
  })
})
