// Whose name a bot's commit carries, and with whose sign-in it pushes.
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  NEVER_PERSON_GIT_PARAMETERS,
  NO_GITHUB_GIT_PARAMETERS,
  NO_GITHUB_TOKEN,
  neverPersonSshEnv
} from '#shared/bots/connectors/bot-github-stand-in-env'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { _resetSecretStoreForTests, setSecretStore } from '#shared/secure-storage/secret-store'
import { CONNECTOR_CLOUD_BOT_OWN_NAME_FEATURE } from '#shared/connectors/connector-works-as'
import { readAccountNote, withAccountNote } from './started-github-account'
import { botGitHubOf } from './bot-github-runtime'
import { BotGitHubSignIns } from './bot-github-sign-in'
import { prepareBotGitHubStandIn } from './bot-github-stand-in'

const gh: { login: string | null } = vi.hoisted(() => ({ login: null }))
vi.mock('../connectors/bot-local-sign-ins', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  knownGhSignIn: () => (gh.login ? 'signed-in' : 'signed-out'),
  knownGhLogin: () => gh.login
}))

const APP = { login: 'orca-bots[bot]', userId: '349' }
const APP_AUTHOR = 'orca-bots[bot] <349+orca-bots[bot]@users.noreply.github.com>'
const gitNamesItsSystemSettings = () =>
  spawnSync('git', ['var', 'GIT_CONFIG_SYSTEM'], {
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '0' }
  }).status === 0
const MAYA = '[user]\n\tname = Maya\n\temail = maya@example.com\n'

describe.skipIf(process.platform === 'win32')("the name on a bot's commit", () => {
  let home: string
  let repo: string
  let env: Record<string, string>

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'bot-git-name-'))
    repo = join(home, 'repo')
    await writeFile(join(home, 'system'), '')
    env = {
      HOME: home,
      PATH: process.env.PATH ?? '',
      GIT_CONFIG_SYSTEM: join(home, 'system'),
      // The test setup turns system settings off.
      GIT_CONFIG_NOSYSTEM: '0'
    }
    execFileSync('git', ['init', '-q', repo], { env })
  })
  afterEach(() => rm(home, { recursive: true, force: true }))

  async function author(): Promise<string> {
    const gained = await prepareBotGitHubStandIn(join(home, 'orca'), env, APP, false)
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: repo, env: { ...env, ...gained }, stdio: 'pipe' })
    git('commit', '-q', '--allow-empty', '-m', 'x')
    return git('log', '-1', '--format=%an <%ae>').toString().trim()
  }

  it("is the app's only where Git would refuse the commit", async ({ skip }) => {
    skip(!gitNamesItsSystemSettings(), 'needs Git 2.41')
    await writeFile(join(home, 'system'), '[user]\n\tuseConfigOnly = true\n')
    expect(await author()).toBe(APP_AUTHOR)
  })

  it.each([
    ['the repository', 'repo/.git/config'],
    ['the person', '.gitconfig'],
    ['the computer', 'system']
  ])('is the one %s has set', async (_, file) => {
    await writeFile(join(home, file), MAYA, { flag: 'a' })
    expect(await author()).toBe('Maya <maya@example.com>')
  })

  /** Where a push to each address would go. */
  async function pushesTo(neverPerson: boolean, addresses: string[]): Promise<string[]> {
    const gained = await prepareBotGitHubStandIn(join(home, 'orca'), env, APP, neverPerson)
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: repo, env: { ...env, ...gained } })
        .toString()
        .trim()
    return addresses.map((address) => {
      git('config', 'remote.origin.url', `${address}acme/web.git`)
      return git('remote', 'get-url', '--push', 'origin').replace('acme/web.git', '')
    })
  }

  it("pushes past the person's SSH key for a bot that is never them", async ({ skip }) => {
    skip(!gitNamesItsSystemSettings(), 'needs Git 2.41')
    const rules = ['insteadOf', 'pushInsteadOf'].map((rule) => `\t${rule} = https://github.com/\n`)
    await writeFile(join(home, '.gitconfig'), `[url "git@github.com:"]\n${rules.join('')}`)
    expect(
      await pushesTo(true, [
        'git@github.com:',
        'ssh://git@github.com/',
        'https://github.com/',
        'git@gitlab.com:'
      ])
    ).toEqual([
      'https://github.com/',
      'https://github.com/',
      'https://github.com/',
      'git@gitlab.com:'
    ])
  })

  it("leaves a person's own bot their SSH key, without gh too", async () => {
    const addresses = ['git@github.com:', 'ssh://git@github.com/', 'https://github.com/']
    expect(await pushesTo(false, addresses)).toEqual(addresses)
  })
})

// Also on Windows, whose Git starts the helper in its own shell.
it("never gives a bot without GitHub the person's sign-in", async () => {
  const home = await mkdtemp(join(tmpdir(), 'bot-git-none-'))
  const helper = '!f() { echo username=maya; echo password=hers; }; f'
  const config = join(home, '.gitconfig')
  execFileSync('git', ['config', '--file', config, 'credential.helper', helper])
  const fill = (added: Record<string, string>) =>
    spawnSync('git', ['credential', 'fill'], {
      input: 'protocol=https\nhost=github.com\npath=acme/web.git\n\n',
      env: { ...process.env, GIT_CONFIG_GLOBAL: config, GIT_TERMINAL_PROMPT: '0', ...added },
      encoding: 'utf8'
    })
  try {
    expect(fill({}).stdout).toContain('password=hers')
    const refused = fill({ GIT_CONFIG_PARAMETERS: NO_GITHUB_GIT_PARAMETERS })
    expect(refused.stdout).not.toContain('password')
    expect(refused.stderr).toContain('not able to work on GitHub on this computer yet')
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

it.each([
  ['the app', NEVER_PERSON_GIT_PARAMETERS],
  ['nobody', NO_GITHUB_GIT_PARAMETERS]
])(
  "sends GitHub no sign-in of the person's in a header for a bot that works as %s",
  async (_, ours) => {
    const home = await mkdtemp(join(tmpdir(), 'bot-git-header-'))
    const config = join(home, '.gitconfig')
    const set = (name: string) =>
      execFileSync('git', ['config', '--file', config, '--add', name, 'Authorization: hers'])
    const sent = (host: string) =>
      spawnSync(
        'git',
        ['config', '--get-urlmatch', 'http.extraHeader', `https://${host}/acme/web`],
        {
          env: { ...process.env, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_PARAMETERS: ours },
          encoding: 'utf8'
        }
      ).stdout.trim()
    try {
      set('http.extraHeader')
      set('http.https://github.com/.extraHeader')
      expect(['github.com', 'www.github.com', 'gitlab.com'].map(sent)).toEqual([
        '',
        '',
        'Authorization: hers'
      ])
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  }
)

it("never lets a bot that isn't its person use their SSH key, however GitHub is written", () => {
  const person = { ...process.env, GIT_SSH_COMMAND: 'echo their key; false' }
  for (const address of ['ssh://git@ssh.github.com:443/', 'git@GITHUB.COM:']) {
    const { stderr } = spawnSync('git', ['ls-remote', `${address}acme/web.git`], {
      env: { ...person, ...neverPersonSshEnv(person) },
      encoding: 'utf8'
    })
    expect(stderr).toContain('never uses the SSH key of this computer')
  }
})

it("knows GitHub in the lines of Windows' ssh", () => {
  const person = { ...process.env, GIT_SSH_COMMAND: "printf 'hostname github.com\\r\\n' #" }
  const { stderr } = spawnSync('git', ['ls-remote', 'git@work:acme/web.git'], {
    env: { ...person, ...neverPersonSshEnv(person) },
    encoding: 'utf8'
  })
  expect(stderr).toContain('never uses the SSH key of this computer')
})

it("asks with the person's own SSH settings file where an alias leads", async () => {
  const home = await mkdtemp(join(tmpdir(), 'bot-git-alias-'))
  const ask = async (host: string) => {
    await writeFile(join(home, 'ssh'), `Host work\n\tHostName ${host}\n\tProxyCommand false\n`)
    const person = {
      ...process.env,
      GIT_SSH_COMMAND: `ssh -F "${join(home, 'ssh').replaceAll('\\', '/')}"`
    }
    return spawnSync('git', ['ls-remote', 'git@work:acme/web.git'], {
      env: { ...person, ...neverPersonSshEnv(person) },
      encoding: 'utf8'
    }).stderr
  }
  try {
    expect(await ask('github.com')).toContain('never uses the SSH key of this computer')
    expect(await ask('gitlab.com')).not.toContain('never uses the SSH key of this computer')
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

// Such a computer's bots work with what it gives them, and would lose it.
it("never starts a team's bot with its person's sign-in before the cloud has answered", async () => {
  const home = await mkdtemp(join(tmpdir(), 'bot-git-unheard-'))
  installFakeAppEnvironment({ getPath: () => home })
  vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] })
  const host = (answer: { features: Set<string> | null }, team = ['scout']) => {
    const parts = {
      records: {
        shareRoles: { onTeam: (id: string) => team.includes(id) },
        list: () => [{ id: 'scout' }, { id: 'own' }]
      },
      getConnectorCloud: () => ({
        cloudFeatures: () => answer.features,
        awaitsFirstAnswer: () => answer.features === null
      })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a chat's start reads only these parts of the host.
    return botGitHubOf(parts as unknown as Parameters<typeof botGitHubOf>[0])
  }
  // Another agent, whose start is the same on every system.
  const start = async (gitHub: ReturnType<typeof host>, id: string, ms: number) => {
    const settled = vi.fn()
    void gitHub.launchEnv('chat', { id }, 'cursor', {}).then(settled)
    await vi.waitFor(async () => {
      await vi.advanceTimersByTimeAsync(0)
      expect(settled.mock.calls.length > 0 || vi.getTimerCount() > 0).toBe(true)
    })
    await vi.advanceTimersByTimeAsync(ms)
    return settled
  }
  try {
    const none = host({ features: null })
    expect(await none.mayChangeChats()).toBe(true)
    expect(await start(none, 'scout', 4_000)).not.toHaveBeenCalled()
    expect(await start(none, 'scout', 2_000)).toHaveBeenCalledWith(
      expect.objectContaining({ GH_TOKEN: NO_GITHUB_TOKEN })
    )
    // Waited for once, and never for a person's own bot.
    expect(await start(none, 'scout', 0)).toHaveBeenCalledOnce()
    expect(await start(none, 'own', 0)).toHaveBeenCalledWith({})
    expect(await host({ features: null }, []).mayChangeChats()).toBe(false)

    // A worker on another computer waits also where this one's sign-in is handled outside; a chat here doesn't.
    vi.stubEnv('ORCA_GITHUB_SIGN_IN', 'external')
    const outside = host({ features: null })
    expect(await start(outside, 'scout', 0)).toHaveBeenCalledWith({})
    const elsewhere = vi.fn()
    void outside.isNeverItsPerson({ id: 'scout' }).then(elsewhere)
    await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0))
    await vi.advanceTimersByTimeAsync(4_000)
    expect(elsewhere).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(elsewhere).toHaveBeenCalledWith(true)
    vi.unstubAllEnvs()

    for (const [features, env] of [
      [
        [CONNECTOR_CLOUD_BOT_OWN_NAME_FEATURE],
        expect.objectContaining({ GH_TOKEN: NO_GITHUB_TOKEN })
      ],
      [[], {}]
    ] as const) {
      const answer: { features: Set<string> | null } = { features: null }
      const late = await start(host(answer), 'scout', 1_000)
      expect(late).not.toHaveBeenCalled()
      answer.features = new Set(features)
      await vi.advanceTimersByTimeAsync(200)
      expect(late).toHaveBeenCalledWith(env)
    }
  } finally {
    vi.unstubAllEnvs()
    vi.useRealTimers()
    await rm(home, { recursive: true, force: true })
  }
})

it('never lets a bot that got a new owner push as the old one, and the new one’s own gh counts', async () => {
  const home = await mkdtemp(join(tmpdir(), 'bot-git-past-owner-'))
  installFakeAppEnvironment({ getPath: () => home })
  const taken = (past: string | null) => ({
    id: 'scout',
    pastOwners: [{ accountId: 'maya', name: 'Maya Lind', until: 1, gh: past }]
  })
  const isNever = (past: string | null, now: string | null) => {
    gh.login = now
    const parts = {
      records: { shareRoles: { onTeam: () => false }, list: () => [taken(past)] },
      getConnectorCloud: () => ({
        cloudFeatures: () => new Set([CONNECTOR_CLOUD_BOT_OWN_NAME_FEATURE]),
        awaitsFirstAnswer: () => false
      })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the question reads only these parts of the host.
    const bots = parts as unknown as Parameters<typeof botGitHubOf>[0]
    return botGitHubOf(bots).isNeverItsPerson({ id: 'scout' })
  }
  try {
    expect(await isNever('maya-gh', 'maya-gh')).toBe(true)
    expect(await isNever('maya-gh', 'lea-gh')).toBe(false)
    expect(await isNever('', 'maya-gh')).toBe(true)
    expect(await isNever(null, 'lea-gh')).toBe(false)
  } finally {
    gh.login = null
    await rm(home, { recursive: true, force: true })
  }
})

it("leaves a team's bot alone where its computer's GitHub sign-in is handled outside", async () => {
  const home = await mkdtemp(join(tmpdir(), 'bot-git-outside-'))
  installFakeAppEnvironment({ getPath: () => home })
  const parts = {
    records: { shareRoles: { onTeam: () => true }, list: () => [] },
    getConnectorCloud: () => ({
      cloudFeatures: () => new Set([CONNECTOR_CLOUD_BOT_OWN_NAME_FEATURE])
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a chat's start reads only these parts of the host.
  const bots = parts as unknown as Parameters<typeof botGitHubOf>[0]
  const starts = (token?: string, agent = 'claude') =>
    botGitHubOf(bots).launchEnv('chat', { id: 'scout' }, agent, { ...process.env, GH_TOKEN: token })
  try {
    expect(Object.keys(await starts())).toContain('GIT_CONFIG_PARAMETERS')
    expect(await starts(undefined, 'cursor')).toMatchObject({ GH_TOKEN: NO_GITHUB_TOKEN })
    // Its chats share one process, so this would reach its person's chats.
    expect(await starts(undefined, 'hermes')).toEqual({})
    await starts(undefined, 'cursor')
    expect(botGitHubOf(bots).hasStandIn('chat')).toBe(true)
    expect(await starts('orca-ph-1')).toEqual({})
    expect(botGitHubOf(bots).hasStandIn('chat')).toBe(false)
    vi.stubEnv('ORCA_GITHUB_SIGN_IN', 'external')
    expect(await starts()).toEqual({})
  } finally {
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true })
  }
})

// Otherwise the chat works on as whoever it started with, while the page names another account.
it("knows an open chat that started with another account than its bot's", async () => {
  const home = await mkdtemp(join(tmpdir(), 'bot-git-changed-'))
  installFakeAppEnvironment({ getPath: () => home })
  const same = { encryptString: Buffer.from, decryptString: String }
  setSecretStore({ isEncryptionAvailable: () => true, describeProtectionGap: () => null, ...same })
  const parts = {
    records: { shareRoles: { onTeam: () => false }, list: () => [{ id: 'scout' }] },
    getConnectorCloud: () => ({
      cloudFeatures: () => new Set([CONNECTOR_CLOUD_BOT_OWN_NAME_FEATURE])
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a chat's start reads only these parts of the host.
  const gitHub = botGitHubOf(parts as unknown as Parameters<typeof botGitHubOf>[0])
  const start = () => gitHub.launchEnv('chat', { id: 'scout' }, 'cursor', {})
  const connect = (userId: string) =>
    gitHub.accounts.connect('scout', { userId, login: `bot-${userId}` }, { token: 't' }, () => true)
  const isOld = () => gitHub.hasOtherAccount('chat', async () => ({ id: 'scout' }))
  try {
    await start()
    expect(await isOld()).toBe(false)
    for (const change of [
      () => connect('1'),
      () => connect('2'),
      () => gitHub.disconnect('scout')
    ]) {
      await change()
      expect(await isOld()).toBe(true)
      await start()
      expect(await isOld()).toBe(false)
    }
    // An agent that outlived Orca keeps what it was started with, whatever its chat's new start says.
    await connect('2')
    const note = withAccountNote({ note: 'tools=a' }, await start())?.note
    expect(readAccountNote('chat', note)).toBe('tools=a')
    expect(await isOld()).toBe(false)
    expect(readAccountNote('chat', 'tools=a')).toBe('tools=a')
    expect(await isOld()).toBe(true)
    // Signing in again as the same account reaches the chat at its next command.
    await connect('2')
    await start()
    await connect('2')
    expect(await isOld()).toBe(false)
  } finally {
    _resetSecretStoreForTests()
    await rm(home, { recursive: true, force: true })
  }
})

it.skipIf(process.platform === 'win32')(
  'waits for the cloud to hear of a new bot, and takes any other refusal at once',
  async () => {
    vi.useFakeTimers()
    try {
      const expiresAt = new Date(Date.now() + 3_600_000).toISOString()
      const value = { ok: true, login: 'orca-bots[bot]', userId: '349', token: 't', expiresAt }
      const ask = vi.fn()
      let account = 'ada'
      const signIns = new BotGitHubSignIns({
        cloudFeatures: () => new Set([CONNECTOR_CLOUD_BOT_OWN_NAME_FEATURE]),
        account: () => account,
        onTeam: () => true,
        ask
      })
      ask.mockResolvedValueOnce({ ok: false, error: 'unknown_bot' })
      ask.mockResolvedValueOnce({ ok: false, error: 'unknown_bot' })
      ask.mockResolvedValueOnce({ ok: true, value: { ...value, code: 'write' } })
      const first = signIns.signIn({ id: 'new' }, 'acme/web')
      await vi.advanceTimersByTimeAsync(10_000)
      await expect(first).resolves.toMatchObject({ as: 'app', token: 't' })
      expect(ask).toHaveBeenCalledTimes(3)

      // Another account signs in while it waits: not asked as that one.
      ask.mockReset().mockResolvedValue({ ok: false, error: 'unknown_bot' })
      const waiting = signIns.signIn({ id: 'new' }, 'acme/docs')
      await vi.advanceTimersByTimeAsync(100)
      account = 'grace'
      await vi.advanceTimersByTimeAsync(10_000)
      await expect(waiting).resolves.toMatchObject({ as: 'nobody' })
      expect(ask).toHaveBeenCalledOnce()

      // The same while it asks: the answer is neither given nor kept.
      const late = Promise.withResolvers<unknown>()
      ask.mockReset().mockReturnValueOnce(late.promise)
      const asking = signIns.signIn({ id: 'new' }, 'acme/docs')
      await vi.advanceTimersByTimeAsync(0)
      account = 'ada'
      late.resolve({ ok: true, value: { ...value, code: 'write' } })
      await expect(asking).resolves.toMatchObject({ as: 'nobody' })
      account = 'grace'
      ask.mockResolvedValue({ ok: false, error: 'unreachable' })
      await expect(signIns.signIn({ id: 'new' }, 'acme/docs')).resolves.toMatchObject({
        as: 'nobody'
      })

      // Never known: it ends, too.
      ask.mockReset().mockResolvedValue({ ok: false, error: 'unknown_bot' })
      const never = signIns.signIn({ id: 'gone' }, 'acme/web')
      await vi.advanceTimersByTimeAsync(10_000)
      await expect(never).resolves.toMatchObject({ as: 'nobody' })

      for (const answer of [
        { ok: false, error: 'unreachable' },
        { ok: true, value: { ok: false, error: 'not_installed' } }
      ]) {
        ask.mockReset().mockResolvedValue(answer)
        await expect(signIns.signIn({ id: 'new' }, 'acme/api')).resolves.toMatchObject({
          as: 'nobody'
        })
        expect(ask).toHaveBeenCalledOnce()
      }
    } finally {
      vi.useRealTimers()
    }
  }
)
