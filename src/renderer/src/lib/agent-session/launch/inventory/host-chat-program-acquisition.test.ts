import { describe, expect, it, vi } from 'vitest'
import type { AppState } from '@/store/types'
import type { ProspectiveWorkspace } from '../routing/agent-launch-route-input'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import type * as HostChatProgram from './host-chat-program'
import type * as HostStructuredAgentAvailability from '@/runtime/native-chat/agent-catalogs/host-structured-agent-availability'
import type * as LocalRuntimeCapabilities from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import type * as HostStructuredAgents from '@/runtime/native-chat/agent-catalogs/host-structured-agents'

// Real agentsOfferedForLaunch/readAgentLaunchChoice eligibility; only host facts are stubbed:
// a local host advertising structured + catalog capabilities, DSH's chat program available,
// and DSH among the host's structured agents. Reverting the preferredChatAgent forwarding in
// acquireAgentLaunchChoices must fail the second case below.
vi.mock('./host-chat-program', async (importOriginal) => {
  const original = await importOriginal<typeof HostChatProgram>()
  const runtimeCaps =
    await import('../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities')
  const surfaceCaps =
    await import('../../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities')
  const bound = {
    executionHostId: 'local',
    runtimeId: null,
    pairingRevision: undefined,
    environmentId: undefined,
    target: undefined,
    hostCapabilities: [
      runtimeCaps.STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
      surfaceCaps.STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY
    ],
    revision: 'test-bound'
  }
  return {
    ...original,
    resolveChatProgramContext: () => bound
  }
})
// readChatProgram reads the published availability snapshot internally, so seed that seam:
// DSH's chat program is available on this host even though its CLI is not detected.
vi.mock(
  '@/runtime/native-chat/agent-catalogs/host-structured-agent-availability',
  async (importOriginal) => {
    const original = await importOriginal<typeof HostStructuredAgentAvailability>()
    const byAgent = new Map([['dsh', { state: 'available', chatProgram: 'available' }]])
    return {
      ...original,
      readHostStructuredAgentAvailability: () => ({ state: 'received', byAgent })
    }
  }
)
vi.mock('@/runtime/native-chat/agent-catalogs/chat-provider-agents', () => ({
  chatProviderAgents: (): TuiAgent[] => ['claude', 'dsh'],
  managedRuntimeChatAgents: () => [],
  useHostStructuredAgentsVersion: () => 0
}))
vi.mock('@/runtime/hosts/capabilities/local-runtime-capabilities', async (importOriginal) => {
  const original = await importOriginal<typeof LocalRuntimeCapabilities>()
  const runtimeCaps =
    await import('../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities')
  const surfaceCaps =
    await import('../../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities')
  return {
    ...original,
    readLocalRuntimeCapabilitiesOrUnknown: () => [
      runtimeCaps.STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
      surfaceCaps.STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY
    ]
  }
})
vi.mock('@/runtime/native-chat/agent-catalogs/host-structured-agents', async (importOriginal) => {
  const original = await importOriginal<typeof HostStructuredAgents>()
  const agents = [{ agent: 'claude' }, { agent: 'dsh' }]
  return {
    ...original,
    readHostStructuredAgents: () => agents,
    readHostStructuredAgentsForRuntime: () => agents
  }
})

import { acquireAgentLaunchChoices } from './host-chat-program-acquisition'

const workspace: ProspectiveWorkspace = { kind: 'floating' }
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: eligibility readers on this floating workspace use only settings/hostStatuses
const state = {
  settings: { agentDefaultSurface: 'terminal', disabledTuiAgents: [] },
  hostStatuses: {}
} as unknown as AppState
const getState = () => state
const detect = async (): Promise<readonly TuiAgent[] | null> => ['claude']

describe('acquireAgentLaunchChoices preferred chat agent', () => {
  it('does not offer a chat-only DSH under the terminal default without a chat preference', async () => {
    const choices = await acquireAgentLaunchChoices(workspace, detect, undefined, false, getState)
    expect(choices.detected).toEqual(['claude'])
    expect(choices.offered).not.toContain('dsh')
  })

  it('offers the preferred chat agent through real eligibility', async () => {
    const choices = await acquireAgentLaunchChoices(
      workspace,
      detect,
      undefined,
      false,
      getState,
      'dsh'
    )
    expect(choices.offered).toContain('dsh')
  })
})
