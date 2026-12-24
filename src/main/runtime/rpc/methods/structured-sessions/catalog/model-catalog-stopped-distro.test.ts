import { afterEach, expect, it, vi } from 'vitest'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { agentSessionRecordFixture } from '../../../../../native-chat/testing/agent-session-record-test-fixture'
import * as distroGate from '../../../../../wsl/filesystem/wsl-path-blocked-distro'
import { partialRuntimeStore } from '../../../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { RpcDispatcher } from '../../../dispatcher'
import { STRUCTURED_AGENT_SESSION_OPTIONS_READ_METHODS } from './structured-agent-session-options-read'

const CHAT = '2f0e6a0c-6a0b-4a55-9b37-0f1f6d0c1a11'

afterEach(() => {
  setStructuredAgentSessionHost(null)
  vi.restoreAllMocks()
})

it.each([
  ['its workspace folder', undefined],
  ['its pinned folder', '\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo\\app']
])("never reads a chat's models from %s while its distro is stopped", async (_from, pinned) => {
  const workspaceFolder = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo'
  const blocked = vi
    .spyOn(distroGate, 'blockedWslDistroForPath')
    .mockResolvedValue({ distro: 'Ubuntu', state: 'stopped' })
  const record = {
    ...agentSessionRecordFixture({ sessionId: CHAT, provider: 'claude' }),
    ...(pinned ? { launchDirectory: pinned } : {})
  }
  const readFrom: unknown[] = []
  const host = {
    sessionAgent: () => 'claude',
    deps: { modelCatalog: {}, store: { getConversation: () => record } },
    readModelCatalog: async ({ workspacePath }: { workspacePath?: string | null }) => {
      readFrom.push(workspacePath)
      return { origin: 'unknown' }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a model read uses only these members.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
  const runtime = new OrcaRuntimeService(partialRuntimeStore())
  runtime.resolveStructuredAgentCatalogWorkspacePath = async () => workspaceFolder
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: STRUCTURED_AGENT_SESSION_OPTIONS_READ_METHODS
  })
  const openPicker = () =>
    dispatcher.dispatch({
      id: 'models',
      authToken: 'test',
      method: 'agentSession.modelCatalog',
      params: { agent: 'claude', sessionId: CHAT, worktree: 'id:repo::folder' }
    })

  await expect(openPicker()).resolves.toMatchObject({ ok: true })
  blocked.mockResolvedValue(null)
  await expect(openPicker()).resolves.toMatchObject({ ok: true })
  expect(readFrom).toEqual([null, pinned ?? workspaceFolder])
})
