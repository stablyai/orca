import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { agentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { codexProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionRecordFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { composeStructuredLaunch } from '../../../runtime/agent-session/launch/structured-agent-launch-composition'
import { isLaunchAccountFenced } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { prepareCodexConnectionLaunch } from '../acquisition/codex-structured-connection-opener'
import { CODEX_STRUCTURED_AGENT } from './codex-structured-agent-definition'
import { codexStructuredLaunchPart } from './codex-structured-launch-resolution'

let root: string

afterEach(async () => {
  vi.unstubAllEnvs()
  if (root) {
    await rm(root, { recursive: true, force: true })
  }
})

it.each([true, false])(
  'fences history transfer before replay resolution (matching fence on ordinary move: %s)',
  async (fencedMove) => {
    root = await mkdtemp(join(tmpdir(), 'codex-replay-fence-'))
    vi.stubEnv('HOME', join(root, 'home'))
    vi.stubEnv('USERPROFILE', join(root, 'home'))
    vi.stubEnv('CODEX_HOME', '')
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'orca'))
    const from = join(root, 'account-a')
    const to = join(root, 'account-b')
    const thread = '01a1873b-dd61-7641-926c-60dddd810887'
    const rollout = join(
      'sessions',
      '2026',
      '12',
      '21',
      `rollout-2026-12-21T00-00-00-${thread}.jsonl`
    )
    const contents =
      '{"type":"session_meta","payload":{"id":"01a1873b-dd61-7641-926c-60dddd810887"}}\n'
    await mkdir(dirname(join(from, rollout)), { recursive: true })
    await writeFile(join(from, rollout), contents)
    const home = (path: string) => agentSessionAccountHome(CODEX_STRUCTURED_AGENT, path)
    const record = {
      ...agentSessionRecordFixture(),
      provider: 'codex',
      launchDirectory: root,
      accountHome: home(from),
      providerHandleChain: [
        {
          linkId: 'saved-thread',
          origin: 'created' as const,
          mintedAtFence: 1,
          observedAt: 1,
          handle: codexProviderHandle(thread)
        }
      ]
    }
    const identity = {
      sessionId: record.sessionId,
      workspaceId: record.location.workspaceId,
      hostId: 'local',
      agent: 'codex',
      providerHandle: codexProviderHandle(thread)
    }
    let selected = from
    const resolve = composeStructuredLaunch(
      CODEX_STRUCTURED_AGENT,
      {
        store: {
          selectWritableRecord: () => ({ kind: 'writable', record }),
          requireWritableRecord: () => record,
          pinLaunchDirectory: async () => record
        },
        resolveWorkspacePath: async () => root,
        resolveBaseEnvironment: async () => ({}),
        resolveAgentEnvironment: async () => ({})
      },
      codexStructuredLaunchPart({
        resolveLaunchArgs: () => [],
        resolveCommand: () => ({ command: process.execPath, prefixArgs: [] }),
        savedSession: { hasProviderTurn: async () => true },
        prepareLaunchAccountHome: async () => home(selected)
      })
    )
    const input = {
      identity,
      fence: record.lease.runtimeFence,
      spawnToken: 'synthetic-reservation'
    }
    const first = await prepareCodexConnectionLaunch(resolve, input, undefined)
    expect(first.codexHome).toBe(from)
    selected = to
    const refusal = await prepareCodexConnectionLaunch(
      resolve,
      { ...input, accountFence: home(from) },
      undefined
    ).then(
      () => null,
      (error: unknown) => error
    )
    expect(isLaunchAccountFenced(refusal)).toBe(true)
    await expect(readFile(join(to, rollout), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(from, rollout), 'utf8')).toBe(contents)
    const allowed = await prepareCodexConnectionLaunch(
      resolve,
      { ...input, ...(fencedMove ? { accountFence: home(to) } : {}) },
      undefined
    )
    expect(allowed.codexHome).toBe(to)
    expect(await readFile(join(to, rollout), 'utf8')).toBe(contents)
  }
)
