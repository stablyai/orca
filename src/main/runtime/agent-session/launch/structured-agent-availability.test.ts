// #81992: the + menu showed loading rows until every agent's `--version` check finished, and each
// check can take up to 5 s. The list must go out once the installed agents are known, while
// `bots.agentChoices` still waits for the version-checked answer so a too-old CLI is not offered.
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionAgentAvailability } from '../../../../shared/agent-session/agent-discovery/agent-session-agent-availability'
import { OrcaRuntimeService } from '../../orca-runtime'
import { hostBotAgentChoices } from '../../rpc/methods/bots-agent-choices'
import { installStructuredAgentAvailability } from './structured-agent-availability'

const versions = vi.hoisted(() => ({
  held: new Map<string, Promise<{ status: 'ready' | 'tooOld' }>>()
}))

vi.mock('./structured-agent-launch-support', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  observeStructuredAgentLaunch: vi.fn(
    async (agent: string) => versions.held.get(agent) ?? { status: 'ready' as const }
  )
}))

vi.mock('../../../preflight/workspace-agent-detection', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  detectAgentsOnHost: vi.fn(async () => ['claude', 'codex'])
}))

const runtime = () => {
  const service = new OrcaRuntimeService()
  vi.spyOn(service, 'requireStore').mockReturnValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the availability check reads only the store's settings.
    { getSettings: () => ({}) } as never
  )
  return service
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 50))

afterEach(() => {
  versions.held.clear()
  vi.restoreAllMocks()
})

it('publishes the installed agents before slow version checks finish, then updates as they settle', async () => {
  const codex = Promise.withResolvers<{ status: 'ready' | 'tooOld' }>()
  versions.held.set('codex', codex.promise)
  const published: { agents: readonly AgentSessionAgentAvailability[]; pending: boolean }[] = []
  installStructuredAgentAvailability(null, runtime()).subscribe((agents, publication) =>
    published.push({ agents, pending: publication?.versionsPending === true })
  )

  await vi.waitFor(() => expect(published.length).toBeGreaterThan(0))
  const early = published[0]
  expect(early.pending).toBe(true)
  expect(early.agents.find((entry) => entry.agent === 'claude')).toMatchObject({
    state: 'available'
  })
  expect(early.agents.find((entry) => entry.agent === 'codex')?.state).not.toBe('refused')

  codex.resolve({ status: 'tooOld' })
  await vi.waitFor(() => expect(published.at(-1)?.pending).toBe(false))
  expect(published.at(-1)?.agents.find((entry) => entry.agent === 'codex')).toMatchObject({
    state: 'refused',
    reason: 'too-old'
  })
})

it('keeps bots.agentChoices waiting for the version-checked answer and leaves out a too-old CLI', async () => {
  const codex = Promise.withResolvers<{ status: 'ready' | 'tooOld' }>()
  versions.held.set('codex', codex.promise)
  const service = new OrcaRuntimeService()
  vi.spyOn(service, 'requireStore').mockReturnValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the agent choices read only the store's settings.
    {
      getSettings: () => ({})
    } as never
  )

  let answered = false
  const choices = hostBotAgentChoices(service).then((result) => {
    answered = true
    return result
  })
  await flush()
  await flush()
  expect(answered).toBe(false)

  codex.resolve({ status: 'tooOld' })
  const result = await choices
  const offered = result.newChatAgents.filter((entry) => !entry.unavailable).map((e) => e.agent)
  expect(offered).toContain('claude')
  expect(offered).not.toContain('codex')
  expect(result.newChatAgents.find((entry) => entry.agent === 'codex')).toEqual({
    agent: 'codex',
    unavailable: 'too-old'
  })
})
