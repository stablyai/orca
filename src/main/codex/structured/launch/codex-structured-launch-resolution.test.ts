import { providerStartupFailureFact } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-failure-text'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import { launchedAgentSessionAccount } from '../../../runtime/agent-session/ownership/agent-session-owner-proof'
import { recordAgentSessionProviderHandle } from '../../../runtime/agent-session/ownership/agent-session-provider-handle-transition'
import { CodexAppServerRequestError } from '../../app-server/codex-app-server-request-error'
import { openCodexThread } from '../threads/codex-structured-thread-open'
import {
  appendFileSync,
  copyFileSync,
  realpathSync,
  readFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { link } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import type * as Os from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { codexProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionRecordFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { resolveStructuredCodexAccountHomePath } from '../../../runtime/agent-session/environment/structured-agent-account-home'
import { SessionMcpTools } from '../../../mcp-servers/session-mcp-tools'
import { NO_LINKED_SKILLS } from '../../../native-chat/native-chat-skill-roots'
import { CODEX_STRUCTURED_AGENT } from './codex-structured-agent-definition'
import { codexStructuredLaunchPart } from './codex-structured-launch-resolution'

const state = vi.hoisted(() => {
  const reserved: readonly string[] = []
  return { homeDir: '', reserved }
})

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof FsPromises>()
  return { ...fs, link: vi.fn(fs.link) }
})

vi.mock('node:os', async (importOriginal) => {
  const os = await importOriginal<typeof Os>()
  return { ...os, homedir: () => state.homeDir }
})

vi.mock('../../../mcp-servers/session-host-mcp-delivery', () => ({
  deliverHostMcpServers: async (
    _sessionId: string,
    _agent: string,
    tools: SessionMcpTools,
    ownNames: () => Promise<readonly string[]>
  ) => {
    state.reserved = await ownNames()
    return tools
  }
}))

const roots: string[] = []

afterEach(() => {
  vi.unstubAllEnvs()
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function writeServers(dir: string, ...names: string[]): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, 'config.toml'),
    names.map((name) => `[mcp_servers.${name}]\ncommand = "${name}"\n`).join('\n')
  )
}

describe('codexStructuredLaunchPart host-list name reservation', () => {
  it('reserves names from the launch account home, not a login-shell CODEX_HOME it overrides', async () => {
    const root = mkdtempSync(join(tmpdir(), 'codex-own-mcp-'))
    roots.push(root)
    state.homeDir = join(root, 'home')
    const accountHome = join(root, 'account')
    const shellHome = join(root, 'third')
    const repo = join(root, 'repo')
    writeServers(join(state.homeDir, '.codex'), 'docs')
    // Launch preparation mirrors ~/.codex's servers into the managed account home.
    writeServers(accountHome, 'docs', 'account-srv')
    writeServers(shellHome, 'third-srv')
    writeServers(join(repo, '.codex'), 'project-srv')
    const environment = { CODEX_HOME: shellHome, ORCA_CODEX_HOME: accountHome }
    const record = {
      ...agentSessionRecordFixture(),
      provider: 'codex',
      providerHandleChain: [],
      accountHome: agentSessionAccountHome(CODEX_STRUCTURED_AGENT, accountHome)
    }
    const identity = {
      sessionId: record.sessionId,
      workspaceId: record.location.workspaceId,
      hostId: record.location.executionHostId,
      agent: 'codex',
      providerHandle: null
    }

    await codexStructuredLaunchPart({
      resolveLaunchArgs: () => [],
      savedSession: { hasProviderTurn: async () => false },
      resolveCommand: () => ({ command: 'codex', prefixArgs: [] })
    })(
      {
        record,
        launchDirectory: async () => repo,
        baseEnvironment: async () => environment,
        launchEnv: () => ({}),
        environment: async () => environment,
        visuals: async () => null,
        instructions: async () => null,
        toolServers: async () => SessionMcpTools.none,
        linkedSkills: async () => NO_LINKED_SKILLS,
        ownSkills: async () => [],
        linkedSkillsRefused: () => {},
        commandSettings: () => ({}),
        readOnly: null,
        toolFree: false
      },
      identity
    )

    expect(state.reserved).toEqual(['docs', 'account-srv', 'project-srv'])
  })
})

it.each(['copy', 'link'])('keeps the latest turn on a return switch with a %s', async (mode) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'codex-return-')))
  vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'data'))
  roots.push(root)
  state.homeDir = root
  const a = agentSessionAccountHome(CODEX_STRUCTURED_AGENT, join(root, '.codex'))
  const b = agentSessionAccountHome(CODEX_STRUCTURED_AGENT, join(root, 'managed'))
  const thread = '01a1873b-dd61-7641-926c-60dddd810887'
  const relative = join(
    'sessions',
    '2026',
    '10',
    '29',
    `rollout-2026-10-29T16-06-51-${thread}.jsonl`
  )
  const original = join(root, '.codex', relative)
  const moved = join(root, 'managed', relative)
  mkdirSync(dirname(original), { recursive: true })
  writeFileSync(original, '{"turn":"A"}\n')
  if (mode === 'copy') {
    vi.mocked(link).mockRejectedValueOnce(
      Object.assign(new Error('cross-volume'), { code: 'EXDEV' })
    )
  }
  const handle = codexProviderHandle(thread)
  const record = {
    ...agentSessionRecordFixture(),
    provider: 'codex',
    accountHome: a,
    launchedAccount: { accountHome: a, fence: 1 },
    providerHandleChain: [
      { linkId: 'created', handle, origin: 'created' as const, mintedAtFence: 1, observedAt: 0 }
    ]
  }
  const prepare = vi.fn(async () =>
    agentSessionAccountHome(
      CODEX_STRUCTURED_AGENT,
      await resolveStructuredCodexAccountHomePath({
        launchEnv: { CODEX_HOME: join(root, 'managed') },
        resolveLaunchHome: () => null
      })
    )
  )
  prepare.mockResolvedValueOnce(b)
  const resolve = codexStructuredLaunchPart({
    resolveLaunchArgs: () => [],
    savedSession: { hasProviderTurn: async () => true },
    resolveCommand: () => ({ command: 'codex', prefixArgs: [] }),
    prepareLaunchAccountHome: prepare
  })
  const retry = () =>
    resolve(
      {
        record,
        launchDirectory: async () => root,
        baseEnvironment: async () => ({}),
        launchEnv: () => ({}),
        environment: async () => ({}),
        visuals: async () => null,
        instructions: async () => null,
        toolServers: async () => SessionMcpTools.none,
        linkedSkills: async () => NO_LINKED_SKILLS,
        ownSkills: async () => [],
        linkedSkillsRefused: () => {},
        commandSettings: () => ({}),
        readOnly: null,
        toolFree: false
      },
      {
        sessionId: record.sessionId,
        workspaceId: record.location.workspaceId,
        hostId: record.location.executionHostId,
        agent: 'codex',
        providerHandle: handle
      }
    )
  expect((await retry()).launch).toMatchObject({
    codexHome: join(root, 'managed'),
    resumeThreadId: thread
  })
  const fence = record.lease.runtimeFence
  const proved = launchedAgentSessionAccount(record, {
    fence,
    awaitingOpen: true,
    launchedAccountHome: b
  })
  expect(proved).toEqual(record.launchedAccount)
  const opened = recordAgentSessionProviderHandle({
    record,
    fence,
    openedAccountHome: b,
    now: 3000,
    link: { linkId: 'resumed', handle, origin: 'resumed', mintedAtFence: fence, observedAt: 3000 }
  })
  expect(opened.launchedAccount).toEqual({ accountHome: b, fence })
  record.launchedAccount = { accountHome: b, fence }
  appendFileSync(moved, '{"turn":"only in B"}\n')
  if (mode === 'link') {
    expect((await retry()).launch.resumeThreadId).toBe(thread)
    expect(readFileSync(original, 'utf8')).toContain('only in B')
    return
  }
  await expect(retry()).rejects.toMatchObject({ reason: 'historyInOtherAccount' })
  await expect(retry()).rejects.toThrow('Switch back')
  expect(readFileSync(original, 'utf8')).toBe('{"turn":"A"}\n')
  expect(readFileSync(moved, 'utf8')).toContain('only in B')
  copyFileSync(moved, original)
  const { launch } = await retry()
  expect(
    launchedAgentSessionAccount(record, {
      fence: fence + 1,
      awaitingOpen: true,
      launchedAccountHome: a
    })
  ).toEqual(record.launchedAccount)
  const request = vi.fn(async () => {
    appendFileSync(moved, '{"turn":"B during retry"}\n')
    throw new CodexAppServerRequestError('thread/resume', -32600, `thread ${thread} is closing`)
  })
  const open = () =>
    openCodexThread({ request }, { ...launch, cwd: root, supersedeIfUnsaved: true }, null)
  const refusal = await open().catch(providerStartupFailureFact)
  expect(refusal).toMatchObject({ kind: 'historyInOtherAccount' })
  if ('kind' in refusal) {
    expect(agentSessionFailureWords(refusal, { surface: 'row', agentName: 'Codex' }).text).toMatch(
      /^Switch back to the previous account/
    )
  }
  await expect(open()).rejects.toMatchObject({ reason: 'historyInOtherAccount' })
  const unreadable = Object.assign(new Error('permission denied'), { code: 'EACCES' })
  await expect(
    openCodexThread(
      { request },
      {
        ...launch,
        cwd: root,
        verifyResume: async () => {
          throw unreadable
        }
      },
      null
    )
  ).rejects.toBe(unreadable)
  expect(request).toHaveBeenCalledTimes(1)
  expect(readFileSync(original, 'utf8')).not.toContain('B during retry')
  prepare.mockImplementationOnce(async () => {
    writeFileSync(moved, '{"turn":"A"}\n{"turn":"changed B"}\n')
    return a
  })
  await expect(retry()).rejects.toThrow('Switch back')
})
