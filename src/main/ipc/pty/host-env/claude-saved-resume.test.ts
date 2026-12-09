import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { resolvePtySpawnHostEnv } from './spawn-host-env'
import { makeRuntimePtySpawnTestDeps } from '../runtime/spawn-preflight-test-deps-fixture'
import { getLocalPtyProvider } from '../provider/registry'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { admitResumeSpawn, type ResumeSpawnAdmission } from './saved-resume-admission'
import { probeRecentClaudeCliVersion } from '../../../claude/cli-capabilities/claude-hook-event-versions'

vi.mock('./saved-resume-admission', () => ({ admitResumeSpawn: vi.fn() }))
vi.mock('../../../codex-cli/command', () => ({ resolveClaudeCommandAsync: async () => 'claude' }))
vi.mock('../../../claude/cli-capabilities/claude-hook-event-versions', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  probeRecentClaudeCliVersion: vi.fn()
}))

const OLD = '10000000-0000-4000-8000-000000000001'
const MOVED = '10000000-0000-4000-8000-000000000002'
const LATEST = '10000000-0000-4000-8000-000000000003'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'orca-claude-saved-resume-'))
  vi.mocked(admitResumeSpawn).mockImplementation(async (_runtime, args) => ({
    verdict: 'admitted',
    refused: { agent: 'claude', providerSession: args.resumeProviderSession! }
  }))
  vi.mocked(probeRecentClaudeCliVersion).mockResolvedValue('2.1.285')
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

/** Claude Code's `←` writes this as the old transcript's last line and continues in `<next>.jsonl`. */
async function moveConversation(from: string, to: string): Promise<void> {
  const turn = JSON.stringify({ type: 'user', sessionId: from, message: { content: 'hi' } })
  const pointer = JSON.stringify({
    type: 'continued-in',
    sessionId: from,
    continuedInSessionId: to
  })
  await writeFile(join(dir, `${from}.jsonl`), `${turn}\n${pointer}\n`)
  await writeFile(
    join(dir, `${to}.jsonl`),
    `${JSON.stringify({ type: 'user', sessionId: to, message: { content: 'hi' } })}\n`
  )
}

function restore(
  overrides: Partial<Parameters<typeof resolvePtySpawnHostEnv>[0]> = {},
  rowsHolding: Pick<AgentStatusIpcPayload, 'paneKey'>[] = []
) {
  const deps = makeRuntimePtySpawnTestDeps()
  return resolvePtySpawnHostEnv({
    launchAgent: 'claude',
    command: `claude --resume '${OLD}'`,
    resumeProviderSession: {
      key: 'session_id',
      id: OLD,
      transcriptPath: join(dir, `${OLD}.jsonl`)
    },
    resumeOrigin: 'saved',
    connectionId: null,
    paneKey: 'tab-1:leaf-1',
    env: { ORCA_SEQUENCED_STARTUP_COMMAND: `claude --resume ${OLD}` },
    cwd: dir,
    shellOverride: undefined,
    expectedWslDistro: null,
    codexSelectionTarget: { runtime: 'host' },
    preAdopted: false,
    isDaemonHostSpawn: false,
    sessionId: undefined,
    callerNamedSession: false,
    mintedSessionId: false,
    resumeOnSelectedAccount: false,
    emptySessionIdSkipsHostEnv: true,
    requestedAgentTeamsPath: undefined,
    provider: getLocalPtyProvider(),
    ...overrides,
    deps: {
      ...deps,
      // SAFETY: the follow reads only this one runtime query.
      runtime: {
        getAgentRowsForProviderSession: () => rowsHolding
      } as unknown as OrcaRuntimeService
    }
  })
}

it('restores a Claude pane into the session its conversation moved to', async () => {
  await moveConversation(OLD, MOVED)
  await moveConversation(MOVED, LATEST)

  const hostEnv = await restore()

  expect(hostEnv.launchCommand).toBe(`claude --resume '${LATEST}'`)
  expect(hostEnv.baseEnv?.ORCA_SEQUENCED_STARTUP_COMMAND).toBe(`claude --resume ${LATEST}`)
  // Identity seeding names the launched session, and admission judged that session too.
  expect(hostEnv.followedClaudeSession?.id).toBe(LATEST)
  expect(vi.mocked(admitResumeSpawn).mock.calls.at(-1)?.[1].resumeProviderSession?.id).toBe(LATEST)
})

it('keeps the recorded session when a native chat holds the moved one', async () => {
  await moveConversation(OLD, MOVED)
  vi.mocked(admitResumeSpawn).mockImplementation(
    async (_runtime, args): Promise<ResumeSpawnAdmission> => ({
      verdict: 'chat-writing',
      refused: { agent: 'claude', providerSession: args.resumeProviderSession! }
    })
  )

  const hostEnv = await restore()

  expect(hostEnv.launchCommand).toBe(`claude --resume '${OLD}'`)
  expect(hostEnv.followedClaudeSession).toBeUndefined()
})

it('keeps the recorded session when the launched CLI may refuse a running background session', async () => {
  await moveConversation(OLD, MOVED)

  vi.mocked(probeRecentClaudeCliVersion).mockResolvedValue('2.1.284')
  expect((await restore()).launchCommand).toBe(`claude --resume '${OLD}'`)
  vi.mocked(probeRecentClaudeCliVersion).mockResolvedValue(null)
  expect((await restore()).followedClaudeSession).toBeUndefined()
})

it('keeps the recorded session when another pane holds the moved one or the launch is not a restore', async () => {
  await moveConversation(OLD, MOVED)

  expect((await restore({}, [{ paneKey: 'tab-2:leaf-1' }])).launchCommand).toContain(OLD)
  expect((await restore({}, [{ paneKey: 'tab-1:leaf-1' }])).launchCommand).toContain(MOVED)
  expect((await restore({ resumeOrigin: undefined })).launchCommand).toContain(OLD)
  expect((await restore({ connectionId: 'ssh-1' })).launchCommand).toContain(OLD)
})
