import { afterEach, beforeEach, expect, it, vi } from 'vitest'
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

const post = (payload: Record<string, unknown>) =>
  postHookEvent(server, buildBody(payload), '/hook/pi')
const typeInPi = (holdsText: boolean) =>
  post({ hook_event_name: 'composer_draft', composer_draft: holdsText })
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
