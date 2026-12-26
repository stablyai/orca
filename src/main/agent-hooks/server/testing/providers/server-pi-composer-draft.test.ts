import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RelayAgentHookServer } from '../../../../../wsl-guest/agent-hooks/server/agent-hook-server'
import { AgentHookServer } from '../../agent-hook-server'
import { buildBody, ingestProgramStatusOsc, PANE, postHookEvent } from '../server.test-fixtures'

let server: AgentHookServer

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  server = new AgentHookServer()
  await server.start({ env: 'production' })
})

afterEach(() => {
  server.stop()
  vi.useRealTimers()
})

type HookReceiver = Parameters<typeof postHookEvent>[0]
const post = (payload: Record<string, unknown>, receiver: HookReceiver = server) =>
  postHookEvent(receiver, buildBody(payload), '/hook/pi')
const typeInPi = (holdsText: boolean, receiver?: HookReceiver) =>
  post({ hook_event_name: 'composer_draft', composer_draft: holdsText }, receiver)
const report = (body: string) => ingestProgramStatusOsc(server, `\x1b]7501;${body}:app=pi\x07`)
const row = () => server.getStatusSnapshotForPane(PANE)[0]

it("shows Pi's compaction and its end while the user types", async () => {
  await post({ hook_event_name: 'agent_end', composer_draft: false })
  vi.setSystemTime(Date.now() + 3 * 60_000)

  await typeInPi(true)
  await typeInPi(false)
  report('state=working')
  expect(row()).toMatchObject({ state: 'working', composerDraft: false })

  await typeInPi(true)
  report('state=done')
  expect(row()).toMatchObject({ state: 'done', composerDraft: true })
})

it('shows a compaction again when the WSL relay reconnects after the user typed', async () => {
  const endpointDir = mkdtempSync(join(tmpdir(), 'orca-relay-pi-draft-'))
  const relay = new RelayAgentHookServer({
    endpointDir,
    env: 'production',
    forward: (envelope) => {
      if (envelope.payload) {
        server.ingestRemote(envelope, 'wsl:Ubuntu')
      }
    }
  })
  try {
    await relay.start({ publishEndpoint: false })
    await post({ hook_event_name: 'agent_end', composer_draft: false }, relay)
    vi.setSystemTime(Date.now() + 3 * 60_000)
    report('state=working')
    vi.setSystemTime(Date.now() + 60_000)
    await typeInPi(true, relay)
    expect(row()).toMatchObject({ state: 'working', composerDraft: true })

    relay.replayCachedPayloadsForPanes()
    vi.setSystemTime(Date.now() + 3 * 60_000)
    report('state=working')
    expect(row()).toMatchObject({ state: 'working', composerDraft: true })
  } finally {
    relay.stop()
    rmSync(endpointDir, { recursive: true, force: true })
  }
})
