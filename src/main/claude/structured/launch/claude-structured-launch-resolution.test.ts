import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { lstat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { claudeProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { installClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { encodeClaudeProjectPaths } from '../../../ai-vault/scanners/claude/claude-project-dir-encoding'
import { claudeLaunchResumesTranscript } from './claude-structured-launch-home'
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

it('resumes a first turn cut off before its handle when the chat folder has since moved', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-moved-first-turn-'))
  roots.push(root)
  const accountHome = join(root, 'claude-home')
  const movedRepo = join(root, 'moved-repo')
  mkdirSync(movedRepo)
  const providerSessionId = '5cb2acdc-b8f7-42d0-a39f-296b59100b52'
  const oldBucket = join(accountHome, 'projects', '-old-repo')
  mkdirSync(oldBucket, { recursive: true })
  writeFileSync(join(oldBucket, `${providerSessionId}.jsonl`), '{}\n')

  const { launch } = await resolveClaudeLaunchPartFixture(
    {
      ...agentSessionRecordFixture(
        agentSessionLeaseFixture({ sessionId: 'sess-first-turn-crash' })
      ),
      provider: 'claude',
      providerHandleChain: [],
      lastRunPlacement: { kind: 'direct', fence: 1 },
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: accountHome }
    },
    { cwd: movedRepo, providerHandle: null }
  )

  expect(launch.options.resume).toBe(providerSessionId)
  expect(launch.options.sessionId).toBeUndefined()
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

it.each([10, 100])(
  'searches history shared by linked accounts once, and a separate account too (%i buckets)',
  async (buckets) => {
    const root = mkdtempSync(join(tmpdir(), 'claude-linked-history-'))
    roots.push(root)
    const selectedHome = join(root, 'selected')
    const profileHome = (id: string) => join(root, 'data', 'claude-profiles', id, 'home')
    for (let index = 0; index < buckets; index++) {
      mkdirSync(join(selectedHome, 'projects', `bucket-${index}`), { recursive: true })
    }
    for (const id of ['linked-a', 'linked-b']) {
      mkdirSync(profileHome(id), { recursive: true })
      symlinkSync(join(selectedHome, 'projects'), join(profileHome(id), 'projects'), 'junction')
    }
    const separateBucket = join(profileHome('separate'), 'projects', 'bucket-0')
    mkdirSync(separateBucket, { recursive: true })
    const transcriptName = '5cb2acdc-b8f7-42d0-a39f-296b59100b52.jsonl'
    const launch = (recordHome = profileHome('linked-a')) =>
      claudeLaunchResumesTranscript({
        router: new ClaudeProfileRouter({
          getSettings: () => ({
            claudeManagedAccounts: [],
            activeClaudeManagedAccountId: null,
            disabledTuiAgents: [],
            agentStatusHooksEnabled: false
          }),
          dataRoot: join(root, 'data'),
          userHome: root,
          env: { CLAUDE_CONFIG_DIR: selectedHome }
        }),
        leafUuid: null,
        adopted: true,
        providerSessionId: '5cb2acdc-b8f7-42d0-a39f-296b59100b52',
        claudeConfigDir: selectedHome,
        recordHome
      })

    vi.mocked(lstat).mockClear()
    await expect(launch()).resolves.toBe(true)
    const probes = vi
      .mocked(lstat)
      .mock.calls.filter(([path]) => String(path).endsWith(transcriptName))
    // Each shared bucket once, plus the separate account's only bucket.
    expect(probes).toHaveLength(buckets + 1)

    writeFileSync(join(separateBucket, transcriptName), '{}\n')
    await expect(launch()).rejects.toMatchObject({ reason: 'historyInOtherAccount' })

    // Linux keeps both Unicode spellings of a name as separate folders; macOS may not.
    const composed = join(root, 'caf\u00e9')
    const decomposed = join(root, 'cafe\u0301')
    mkdirSync(composed)
    if (existsSync(decomposed)) {
      return
    }
    rmSync(join(separateBucket, transcriptName))
    mkdirSync(join(decomposed, 'bucket-0'), { recursive: true })
    writeFileSync(join(decomposed, 'bucket-0', transcriptName), '{}\n')
    for (const [id, target] of [
      ['composed', composed],
      ['decomposed', decomposed]
    ]) {
      mkdirSync(profileHome(id), { recursive: true })
      symlinkSync(target, join(profileHome(id), 'projects'), 'junction')
    }
    await expect(launch(profileHome('composed'))).rejects.toMatchObject({
      reason: 'historyInOtherAccount'
    })
  }
)
