import { afterEach, expect, it, vi } from 'vitest'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { agentSessionRecordFixture } from '../../../../../native-chat/testing/agent-session-record-test-fixture'
import * as distroGate from '../../../../../wsl/filesystem/wsl-path-blocked-distro'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { partialRuntimeStore } from '../../../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { RpcDispatcher } from '../../../dispatcher'
import { STRUCTURED_AGENT_SESSION_OPTIONS_READ_METHODS } from './structured-agent-session-options-read'

type ModelCatalog = Awaited<ReturnType<OrcaRuntimeService['structuredAgentModelCatalog']>>

const CHAT = '2f0e6a0c-6a0b-4a55-9b37-0f1f6d0c1a11'
const WORKSPACE = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo'
const PINNED = `${WORKSPACE}\\app`
const STOPPED = { distro: 'Ubuntu', state: 'stopped' } as const

afterEach(() => {
  setStructuredAgentSessionHost(null)
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** A saved chat's picker; `readFrom` lists every folder its models were asked for. */
function picker(launchDirectory?: string) {
  const readFrom: unknown[] = []
  const noteFolder = async ({ workspacePath }: { workspacePath?: string | null }) => {
    readFrom.push(workspacePath)
    return { origin: 'unknown' }
  }
  const record = {
    ...agentSessionRecordFixture({ sessionId: CHAT, provider: 'claude' }),
    ...(launchDirectory ? { launchDirectory } : {})
  }
  const modelCatalog = {
    captureRead: () => ({ current: () => true }),
    demand: noteFolder,
    demandAndRead: noteFolder,
    read: noteFolder
  }
  const host = {
    sessionAgent: () => 'claude',
    deps: { modelCatalog, store: { getConversation: () => record } },
    readModelCatalog: noteFolder
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a model read uses only these members.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
  const runtime = new OrcaRuntimeService(partialRuntimeStore())
  runtime.resolveStructuredAgentCatalogWorkspacePath = async () => WORKSPACE
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a model read uses only these members.
  runtime.structuredAgentModelCatalog = async () => modelCatalog as unknown as ModelCatalog
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: STRUCTURED_AGENT_SESSION_OPTIONS_READ_METHODS
  })
  const open = (worktree = 'id:repo::folder') =>
    dispatcher.dispatch({
      id: 'models',
      authToken: 'test',
      method: 'agentSession.modelCatalog',
      params: { agent: 'claude', sessionId: CHAT, worktree }
    })
  const openForAgent = (waitForListing: boolean) =>
    dispatcher.dispatch({
      id: 'agent-models',
      authToken: 'test',
      method: 'agentSession.modelCatalog',
      params: { agent: 'codex', worktree: 'id:repo::folder', waitForListing }
    })
  return { open, openForAgent, readFrom }
}

it.each([
  ['its workspace folder', undefined, WORKSPACE],
  ['its pinned folder', PINNED, PINNED]
])(
  "never reads a chat's models from %s while its distro is stopped",
  async (_from, pin, folder) => {
    const blocked = vi.spyOn(distroGate, 'blockedWslDistroForPath').mockResolvedValue(STOPPED)
    const { open, readFrom } = picker(pin)
    await expect(open()).resolves.toMatchObject({ ok: true })
    blocked.mockResolvedValue(null)
    await expect(open()).resolves.toMatchObject({ ok: true })
    expect(readFrom).toEqual([null, folder])
  }
)

it.each([false, true])(
  "never reads another agent's models from the folder while its distro is stopped (waits: %s)",
  async (waits) => {
    const blocked = vi.spyOn(distroGate, 'blockedWslDistroForPath').mockResolvedValue(STOPPED)
    const { openForAgent, readFrom } = picker()
    await expect(openForAgent(waits)).resolves.toMatchObject({ ok: true })
    blocked.mockResolvedValue(null)
    await expect(openForAgent(waits)).resolves.toMatchObject({ ok: true })
    expect(readFrom).toEqual([null, WORKSPACE])
  }
)

it("never lists a floating chat's folder afterwards while its distro is stopped", async () => {
  const blocked = vi.spyOn(distroGate, 'blockedWslDistroForPath').mockResolvedValue(STOPPED)
  const { open, readFrom } = picker()
  await open(FLOATING_TERMINAL_WORKTREE_ID)
  await vi.waitFor(() => expect(blocked).toHaveBeenCalled())
  await new Promise((resolve) => setImmediate(resolve))
  expect(readFrom).toEqual([null])

  blocked.mockResolvedValue(null)
  await open(FLOATING_TERMINAL_WORKTREE_ID)
  await vi.waitFor(() => expect(readFrom).toEqual([null, null, WORKSPACE]))
})

it.each([undefined, PINNED])(
  'answers when the distro check never does (pinned: %s)',
  async (pin) => {
    vi.useFakeTimers()
    vi.spyOn(distroGate, 'blockedWslDistroForPath').mockReturnValue(new Promise(() => {}))
    const { open, readFrom } = picker(pin)
    const answered = open()
    await vi.advanceTimersByTimeAsync(60_000)
    await expect(answered).resolves.toMatchObject({ ok: true })
    expect(readFrom).toEqual([null])
  }
)
