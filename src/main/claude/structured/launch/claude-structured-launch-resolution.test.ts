import {
  appendFileSync,
  existsSync,
  readFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { claudeProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { prepareClaudeTerminalAccount } from '../../../claude-accounts/runtime-auth/pane-launch-account'
import {
  claudeProfileHistoryDirs,
  installClaudeProfileRouter
} from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { findClaudeAccount } from '../../../claude-accounts/selection/runtime-selection'
import { encodeClaudeProjectPaths } from '../../../ai-vault/scanners/claude/claude-project-dir-encoding'
import { claudeNamingInvocation } from '../../conversation-naming/claude-naming-invocation'
import { ClaudeConversationNaming } from '../../conversation-naming/claude-conversation-naming'
import * as durable from '../../../filesystem/durable-file-write'
import { copyClaudeConversation } from '../../transcripts/claude-conversation-copy'
import * as transcript from '../../transcripts/claude-rewind-transcript'
import { resolveClaudeLaunchPartFixture } from './claude-structured-launch-part.test-fixture'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return { ...actual, lstat: vi.fn(actual.lstat) }
})

const roots: string[] = []

afterEach(() => {
  installClaudeProfileRouter(undefined)
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

it('resumes the transcript a chat wrote before its first turn committed a handle', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-first-turn-resume-'))
  roots.push(root)
  const accountHome = join(root, 'claude-home')
  const repo = join(root, 'repo')
  const providerSessionId = '5cb2acdc-b8f7-42d0-a39f-296b59100b52'
  const link = join(root, 'repo-link')
  mkdirSync(repo)
  symlinkSync(repo, link, 'junction')
  // Claude files the transcript under realpath(cwd), which differs from a symlinked or macOS /var launch path.
  const bucket = join(
    accountHome,
    'projects',
    encodeClaudeProjectPaths(realpathSync.native(repo))[0]
  )
  mkdirSync(bucket, { recursive: true })
  writeFileSync(join(bucket, `${providerSessionId}.jsonl`), '{}\n')
  const record = {
    ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: 'sess-first-turn-crash' })),
    provider: 'claude',
    providerHandleChain: [],
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: accountHome }
  }

  for (const cwd of [repo, link]) {
    const { launch } = await resolveClaudeLaunchPartFixture(record, { cwd, providerHandle: null })
    expect(launch.options.resume).toBe(providerSessionId)
    expect(launch.options.sessionId).toBeUndefined()
  }
})

it('never starts a taken-over conversation fresh before its first turn', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-adopted-resume-'))
  roots.push(root)
  const repo = join(root, 'repo')
  mkdirSync(repo)
  const selectedHome = join(root, 'selected')
  const otherHome = join(root, 'data', 'claude-profiles', 'other', 'home')
  const bucket = encodeClaudeProjectPaths(realpathSync.native(repo))[0]
  for (const home of [selectedHome, otherHome]) {
    mkdirSync(join(home, 'projects', bucket), { recursive: true })
  }
  installClaudeProfileRouter(
    new ClaudeProfileRouter({
      getSettings: () => ({
        claudeManagedAccounts: [],
        activeClaudeManagedAccountId: null,
        disabledTuiAgents: [],
        agentStatusHooksEnabled: false
      }),
      dataRoot: join(root, 'data'),
      userHome: root,
      env: { CLAUDE_CONFIG_DIR: selectedHome }
    })
  )
  const providerSessionId = '5cb2acdc-b8f7-42d0-a39f-296b59100b52'
  const handle = claudeProviderHandle(providerSessionId, null)
  const link = (linkId: string, origin: 'created' | 'adopted' | 'resumed', fence: number) => ({
    linkId,
    origin,
    handle,
    mintedAtFence: fence,
    observedAt: fence
  })
  const adopted = link('link-1', 'adopted', 1)
  const resolve = (providerHandleChain: ReturnType<typeof link>[]) =>
    resolveClaudeLaunchPartFixture(
      {
        ...agentSessionRecordFixture(agentSessionLeaseFixture()),
        providerHandleChain,
        accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: otherHome }
      },
      { cwd: repo, providerHandle: handle }
    )
  const transcript = join(otherHome, 'projects', bucket, `${providerSessionId}.jsonl`)
  writeFileSync(transcript, '{}\n')

  // The second chain is the same chat reopened: each start appends a resume without a leaf.
  for (const chain of [[adopted], [adopted, link('link-2', 'resumed', 2)]]) {
    await expect(resolve(chain)).rejects.toMatchObject({ reason: 'historyInOtherAccount' })
  }

  // In no account, Claude itself must refuse the resume.
  rmSync(transcript)
  const missing = await resolve([adopted])
  expect(missing.launch.options.resume).toBe(providerSessionId)

  const ordinary = await resolve([link('link-1', 'created', 1), link('link-2', 'resumed', 2)])
  expect(ordinary.launch.options.sessionId).toBe(providerSessionId)
})

it('uses System default without creating folders for an unsaved or wrong-runtime host selection while keeping sign-in and history', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-unsaved-host-selection-'))
  roots.push(root)
  const dataRoot = join(root, 'data')
  const userHome = join(root, 'home')
  const orphanProjects = join(dataRoot, 'claude-profiles', 'old-orphan', 'home', 'projects')
  mkdirSync(join(userHome, '.claude'), { recursive: true })
  mkdirSync(orphanProjects, { recursive: true })
  const wslOnly = {
    id: 'wsl-only',
    email: 'wsl@example.com',
    managedAuthPath: '/home/alice/.orca/claude-profiles/wsl-only',
    managedAuthRuntime: 'wsl' as const,
    wslDistro: 'Ubuntu',
    authMethod: 'subscription-oauth' as const,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }
  const runSetup = vi.fn(async ({ profile }: { profile: { home: string } }) => {
    mkdirSync(profile.home, { recursive: true })
    writeFileSync(join(profile.home, '..', 'profile.json'), '{"version":1}\n')
    return { outcome: 'prepared' as const, surfaces: {}, warnings: [] }
  })
  const hostAcct = {
    ...wslOnly,
    id: 'host-acct',
    email: 'host@example.com',
    managedAuthPath: join(dataRoot, 'claude-profiles', 'host-acct', 'home'),
    managedAuthRuntime: 'host' as const,
    wslDistro: undefined
  }
  let accounts: (typeof wslOnly | typeof hostAcct)[] = [wslOnly]
  let activeId = 'ghost'
  const router = new ClaudeProfileRouter({
    getSettings: () => ({
      claudeManagedAccounts: accounts,
      activeClaudeManagedAccountId: activeId,
      activeClaudeManagedAccountIdsByRuntime: { host: activeId, wsl: {} },
      disabledTuiAgents: [],
      agentStatusHooksEnabled: false
    }),
    dataRoot,
    userHome,
    env: {},
    runSetup
  })
  installClaudeProfileRouter(router)

  for (const invalidId of ['ghost', 'wsl-only']) {
    activeId = invalidId
    expect(router.selectedProfile()).toBeNull()
    const prep = await router.prepareLaunch()
    expect(prep.provenance).toBe('system')
    expect(prep.envPatch.CLAUDE_CONFIG_DIR).toBeUndefined()
    expect(router.terminalEnv().CLAUDE_CONFIG_DIR).toBeUndefined()
    expect(existsSync(join(dataRoot, 'claude-profiles', invalidId, 'home'))).toBe(false)
  }
  expect(runSetup).not.toHaveBeenCalled()

  // Replacing the accounts array between lookups invalidates the index immediately; first doubled ID wins.
  activeId = 'host-acct'
  accounts = [hostAcct, { ...hostAcct, email: 'second@example.com' }]
  expect(router.selectedProfile()?.accountId).toBe('host-acct')
  expect(findClaudeAccount({ claudeManagedAccounts: accounts }, 'host-acct')?.email).toBe(
    'host@example.com'
  )
  accounts = [wslOnly]
  expect(router.selectedProfile()).toBeNull()
  accounts = [hostAcct]
  expect(router.selectedProfile()?.accountId).toBe('host-acct')

  // Controls: old unsaved folder history is still listed; provisional sign-in still sets up.
  expect(claudeProfileHistoryDirs('projects')).toContain(orphanProjects)
  const provisionalHome = await router.prepareAccount('signin-provisional', 'setup')
  expect(existsSync(provisionalHome)).toBe(true)
})

function managedClaudeProfile() {
  const root = mkdtempSync(join(tmpdir(), 'claude-copy-'))
  roots.push(root)
  const router = new ClaudeProfileRouter({
    getSettings: () => ({
      claudeManagedAccounts: [],
      activeClaudeManagedAccountId: null,
      disabledTuiAgents: [],
      agentStatusHooksEnabled: false
    }),
    dataRoot: join(root, 'data'),
    userHome: root,
    env: {}
  })
  const configDir = join(root, 'managed')
  const envPatch = {
    CLAUDE_CONFIG_DIR: configDir,
    ORCA_CLAUDE_PROFILE_POINTER: join(root, 'pointer')
  }
  const prepare = async () => ({ configDir, provenance: 'profile:managed', envPatch })
  vi.spyOn(router, 'prepareLaunch').mockImplementation(prepare)
  vi.spyOn(router, 'terminalEnv').mockReturnValue(envPatch)
  installClaudeProfileRouter(router)
  return { root, prepare, configDir }
}

it('resumes a copy from its own transcript folder with its own OAuth environment', async () => {
  const { root, configDir } = managedClaudeProfile()
  const copyEnv = { CLAUDE_CONFIG_DIR: join(root, 'copy'), CLAUDE_CODE_OAUTH_TOKEN: 'copy-fixture' }
  const cwd = realpathSync(root)
  const bucket = join(copyEnv.CLAUDE_CONFIG_DIR, 'projects', encodeClaudeProjectPaths(cwd)[0])
  mkdirSync(bucket, { recursive: true })
  const providerSessionId = '5cb2acdc-b8f7-42d0-a39f-296b59100b52'
  writeFileSync(join(bucket, `${providerSessionId}.jsonl`), '{}\n')
  const record = {
    ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: 'sess-first-turn-crash' })),
    provider: 'claude',
    agentCopy: 'claude.gateway',
    providerHandleChain: [],
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: configDir }
  }
  const { launch, env } = await resolveClaudeLaunchPartFixture(record, {
    cwd,
    providerHandle: null,
    copyEnv
  })
  expect(env).toMatchObject(copyEnv)
  expect(launch.claudeConfigDir).toBe(copyEnv.CLAUDE_CONFIG_DIR)
  expect(launch.options.resume).toBe(providerSessionId)
})

it('routes only terminals with their own Claude account outside the managed profile', async () => {
  const { root, prepare, configDir } = managedClaudeProfile()
  const terminal = async (agentEnv: Record<string, string>, agentCopy?: string) => {
    const args = { env: { ...agentEnv }, launchConfig: { agentCopy, agentEnv, agentArgs: '' } }
    const auth = await prepareClaudeTerminalAccount(args, { runtime: 'host' }, prepare)
    return { ...args.env, ...auth?.envPatch }
  }
  const folder = { CLAUDE_CONFIG_DIR: join(root, 'copy') }
  const token = { CLAUDE_CODE_OAUTH_TOKEN: 'copy-fixture' }
  expect(await terminal(folder, 'claude.gateway')).toMatchObject(folder)
  expect(await terminal(token, 'claude.gateway')).not.toHaveProperty('ORCA_CLAUDE_PROFILE_POINTER')
  expect(await terminal({}, 'claude.plain')).toMatchObject({ CLAUDE_CONFIG_DIR: configDir })
  expect(await terminal(folder)).toMatchObject({ CLAUDE_CONFIG_DIR: configDir })
})

it.each([
  ['work', 'host', false],
  ['~/work', 'host', true],
  ['~/work', 'wsl', false]
] as const)(
  'routes a copy folder %s on %s only when absolute there',
  async (folder, runtime, own) => {
    const { configDir, prepare } = managedClaudeProfile()
    const agentEnv = { CLAUDE_CONFIG_DIR: folder }
    const args = {
      env: { ...agentEnv },
      launchConfig: { agentCopy: 'claude.work', agentEnv, agentArgs: '' }
    }
    const auth = await prepareClaudeTerminalAccount(args, { runtime }, prepare)
    expect({ ...args.env, ...auth?.envPatch }.CLAUDE_CONFIG_DIR).toBe(
      own ? `${homedir()}/work` : configDir
    )
  }
)

it('carries Claude history to a copy and back without losing intervening turns', async () => {
  const { root, configDir } = managedClaudeProfile()
  const cwd = realpathSync(root)
  const home = join(root, 'copy')
  const id = '5cb2acdc-b8f7-42d0-a39f-296b59100b52'
  const handle = claudeProviderHandle(id, 'leaf')
  const bucket = join('projects', encodeClaudeProjectPaths(cwd)[0])
  const file = (dir: string) => join(dir, bucket, `${id}.jsonl`)
  mkdirSync(join(configDir, bucket), { recursive: true })
  writeFileSync(file(configDir), 'first\n')
  const record = {
    ...agentSessionRecordFixture(agentSessionLeaseFixture()),
    provider: 'claude',
    providerHandleChain: [
      { linkId: 'link', origin: 'created' as const, handle, mintedAtFence: 1, observedAt: 1 }
    ],
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: configDir }
  }
  const launch = (dir: string) =>
    resolveClaudeLaunchPartFixture(
      { ...record, agentCopy: 'claude.gateway' },
      { cwd, providerHandle: handle, copyEnv: { CLAUDE_CONFIG_DIR: dir } }
    )
  expect((await launch(home)).launch.options.resume).toBe(id)
  expect(readFileSync(file(home), 'utf8')).toBe('first\n')
  writeFileSync(file(home), 'first\nsecond\n')
  expect(readFileSync(file(configDir), 'utf8')).toBe('first\n')
  const back = await resolveClaudeLaunchPartFixture(
    {
      ...record,
      launchedAccount: {
        fence: 2,
        accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: home },
        copyHome: true as const
      }
    },
    { cwd, providerHandle: handle }
  )
  expect(back.launch.options.resume).toBe(id)
  expect(readFileSync(file(configDir), 'utf8')).toBe('first\nsecond\n')
  expect(readFileSync(file(home), 'utf8')).toBe('first\nsecond\n')
  writeFileSync(file(home), 'independent history\n')
  await expect(launch(home)).rejects.toMatchObject({
    reason: 'launchPreparationFailed',
    message: expect.stringContaining('different conversation history')
  })
  expect(readFileSync(file(home), 'utf8')).toBe('independent history\n')
  const blocked = join(root, 'blocked')
  writeFileSync(blocked, 'file')
  await expect(launch(blocked)).rejects.toMatchObject({
    reason: 'launchPreparationFailed',
    message: expect.stringContaining('Could not copy Claude chat history.')
  })
})

function returningClaudeChat() {
  const { root, configDir } = managedClaudeProfile()
  const cwd = realpathSync(root)
  const home = join(root, 'copy')
  const id = '5cb2acdc-b8f7-42d0-a39f-296b59100b52'
  const handle = claudeProviderHandle(id, 'leaf')
  const record = {
    ...agentSessionRecordFixture(agentSessionLeaseFixture()),
    provider: 'claude',
    providerHandleChain: [
      { linkId: 'link', origin: 'created' as const, handle, mintedAtFence: 1, observedAt: 1 }
    ],
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: configDir },
    launchedAccount: {
      fence: 2,
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: home },
      copyHome: true as const
    }
  }
  const file = (dir: string) => {
    const bucket = join(dir, 'projects', encodeClaudeProjectPaths(cwd)[0])
    mkdirSync(bucket, { recursive: true })
    return join(bucket, `${id}.jsonl`)
  }
  const standard = file(configDir)
  const copy = file(home)
  const first = '{"type":"user","uuid":"first"}\n'
  writeFileSync(standard, first)
  writeFileSync(copy, `${first}{"type":"assistant","uuid":"leaf"}\n`)
  const back = () => resolveClaudeLaunchPartFixture(record, { cwd, providerHandle: handle })
  return { cwd, record, standard, copy, back }
}

const namingSnapshot = (cwd: string) =>
  claudeNamingInvocation(
    {
      store: {
        selectWritableRecord: vi.fn(),
        requireWritableRecord: vi.fn(),
        pinLaunchDirectory: vi.fn()
      },
      resolveWorkspacePath: async () => cwd,
      resolveBaseEnvironment: async () => ({}),
      resolveAgentEnvironment: async () => ({})
    },
    () => [],
    () => ({ command: 'claude', prefixArgs: [] })
  )

it('keeps a rename at rest in the last launch folder and on the return trip', async () => {
  const { cwd, record, standard, copy, back } = returningClaudeChat()
  const naming = new ClaudeConversationNaming({ snapshot: namingSnapshot(cwd) })
  await naming.accept({ record, name: 'Invoices', sequence: 1 })
  expect(readFileSync(copy, 'utf8')).toContain('"customTitle":"Invoices"')
  expect(readFileSync(standard, 'utf8')).not.toContain('Invoices')
  await back()
  expect(readFileSync(standard, 'utf8')).toContain('"agentName":"Invoices"')
})

it('names a chat at rest in the selected account unless a copy home ran it last', async () => {
  const { cwd, record } = returningClaudeChat()
  const { copyHome: _copy, ...launchedAccount } = record.launchedAccount
  const home = async (chat: AgentSessionRecord) => (await namingSnapshot(cwd)(chat)).home
  const selected = join(dirname(record.accountHome.path), '.claude')
  expect(await home({ ...record, launchedAccount })).toBe(selected)
  expect(await home(record)).toBe(launchedAccount.accountHome.path)
})

it('ignores metadata from opening and closing standard Claude without sending a turn', async () => {
  const { standard, copy, back } = returningClaudeChat()
  appendFileSync(standard, '{"type":"mode"}\n{"type":"api-request-route"}\n{"type":"cost-state"}\n')
  await back()
  expect(readFileSync(standard, 'utf8')).toEqual(readFileSync(copy, 'utf8'))
})

it('leaves both transcripts intact when both folders gained a turn', async () => {
  const { standard, copy, back } = returningClaudeChat()
  appendFileSync(standard, '{"type":"mode"}\n{"type":"user","uuid":"other"}\n')
  const before = [standard, copy].map((file) => readFileSync(file, 'utf8'))
  await expect(back()).rejects.toThrow('different conversation history')
  expect([standard, copy].map((file) => readFileSync(file, 'utf8'))).toEqual(before)
})

it('refuses stale history when the previous copy transcript is missing', async () => {
  const { record, standard, copy, back } = returningClaudeChat()
  const original = readFileSync(standard, 'utf8')
  rmSync(copy)
  await expect(back()).rejects.toThrow(record.launchedAccount.accountHome.path)
  expect(readFileSync(standard, 'utf8')).toBe(original)
})

it.each(['same folder', 'another folder', 'cleared'])(
  'requires a copy transcript only once the chat has history (%s)',
  async (next) => {
    const { cwd, record, standard, copy } = returningClaudeChat()
    rmSync(standard)
    rmSync(copy)
    const { path } = record.launchedAccount.accountHome
    const copyEnv = {
      'same folder': { CLAUDE_CONFIG_DIR: path },
      'another folder': { CLAUDE_CONFIG_DIR: `${path}-2` }
    }[next]
    const [link] = record.providerHandleChain
    const start = (origin: 'created' | 'adopted', leaf: string | null) => {
      const handle = claudeProviderHandle(link.handle.nativeId, leaf)
      return resolveClaudeLaunchPartFixture(
        {
          ...record,
          ...(copyEnv ? { agentCopy: 'claude.gateway' } : {}),
          providerHandleChain: [{ ...link, origin, handle }]
        },
        { cwd, providerHandle: handle, copyEnv }
      )
    }
    const { launch } = await start('created', null)
    expect(launch.options.resume).toBeUndefined()
    expect(launch.options.sessionId).toBe(link.handle.nativeId)
    expect(launch.claudeConfigDir).toBe(copyEnv?.CLAUDE_CONFIG_DIR ?? record.accountHome.path)
    await expect(start('created', 'leaf')).rejects.toThrow(`missing from ${path}`)
    await expect(start('adopted', null)).rejects.toThrow(`missing from ${path}`)
  }
)

it('keeps a destination turn appended while staging the replacement', async () => {
  const { standard, copy, back } = returningClaudeChat()
  const original = readFileSync(standard, 'utf8')
  const latest = readFileSync(copy, 'utf8')
  const turn = '{"type":"user","uuid":"concurrent"}\n'
  const tempPath = durable.durableWriteTempPath
  const stage = vi.spyOn(durable, 'durableWriteTempPath').mockImplementationOnce((path) => {
    appendFileSync(standard, turn)
    return tempPath(path)
  })
  try {
    await expect(back()).rejects.toThrow('changed during the copy')
    expect(readFileSync(standard, 'utf8')).toBe(original + turn)
    expect(readFileSync(copy, 'utf8')).toBe(latest)
  } finally {
    stage.mockRestore()
  }
})

it('forks from the last Claude transcript into the agent copy folder', async () => {
  const { root, configDir } = managedClaudeProfile()
  const home = join(root, 'copy')
  const sessionId = '5cb2acdc-b8f7-42d0-a39f-296b59100b52'
  const source = join(configDir, 'projects', 'workspace')
  mkdirSync(source, { recursive: true })
  writeFileSync(join(source, `${sessionId}.jsonl`), 'latest')
  const destination = join(home, 'projects', 'workspace')
  mkdirSync(destination, { recursive: true })
  writeFileSync(join(destination, `${sessionId}.jsonl`), 'earlier')
  const accountHome = { variable: 'CLAUDE_CONFIG_DIR', path: configDir }
  const input = {
    record: {
      ...agentSessionRecordFixture(agentSessionLeaseFixture()),
      provider: 'claude',
      agentCopy: 'claude.gateway',
      accountHome,
      launchedAccount: { fence: 1, accountHome }
    },
    accountHome,
    providerSessionId: sessionId,
    identity: {
      sessionId: 'source',
      workspaceId: 'workspace',
      hostId: 'local',
      agent: 'claude' as const,
      providerHandle: null
    },
    checkpoint: {
      selectedItemId: 'item',
      settled: true,
      throughMessage: { sessionId, uuid: 'leaf' }
    },
    copyEnv: { CLAUDE_CONFIG_DIR: home }
  }
  const worker = vi
    .spyOn(transcript, 'materializeClaudeConversationTranscript')
    .mockImplementation(async ({ destinationDirectory, sourcePath }) => {
      mkdirSync(destinationDirectory!, { recursive: true })
      const filePath = join(destinationDirectory!, 'fork.jsonl')
      writeFileSync(filePath, readFileSync(sourcePath))
      return {
        filePath,
        sessionId: 'fork',
        resumeCursor: 'leaf',
        coverage: { unit: 'claude-entry', ids: ['leaf'] }
      }
    })
  try {
    const fork = await copyClaudeConversation(input, { CLAUDE_CONFIG_DIR: configDir })
    expect(fork.filePath).toBe(join(home, 'projects', 'workspace', 'fork.jsonl'))
    expect(readFileSync(fork.filePath!, 'utf8')).toBe('latest')
  } finally {
    worker.mockRestore()
  }
})
