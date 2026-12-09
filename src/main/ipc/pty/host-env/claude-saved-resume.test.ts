import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { resolvePtySpawnHostEnv } from './spawn-host-env'
import { makeRuntimePtySpawnTestDeps } from '../runtime/spawn-preflight-test-deps-fixture'
import { getLocalPtyProvider } from '../provider/registry'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'

const OLD = '10000000-0000-4000-8000-000000000001'
const MOVED = '10000000-0000-4000-8000-000000000002'
const LATEST = '10000000-0000-4000-8000-000000000003'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'orca-claude-saved-resume-'))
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
})

it('keeps the recorded session when another pane holds the moved one or the launch is not a restore', async () => {
  await moveConversation(OLD, MOVED)

  expect((await restore({}, [{ paneKey: 'tab-2:leaf-1' }])).launchCommand).toContain(OLD)
  expect((await restore({}, [{ paneKey: 'tab-1:leaf-1' }])).launchCommand).toContain(MOVED)
  expect((await restore({ resumeOrigin: undefined })).launchCommand).toContain(OLD)
  expect((await restore({ connectionId: 'ssh-1' })).launchCommand).toContain(OLD)
})
