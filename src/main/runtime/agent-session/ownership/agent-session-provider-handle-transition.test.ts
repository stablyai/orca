import { expect, it } from 'vitest'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  MAX_AGENT_SESSION_PROVIDER_HANDLE_LINKS,
  appendAgentSessionProviderHandleLink,
  type AgentSessionProviderHandleLink
} from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { claudeProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { recordAgentSessionProviderHandle } from './agent-session-provider-handle-transition'

function link(fence: number): AgentSessionProviderHandleLink {
  return {
    linkId: `link-${fence}`,
    handle: claudeProviderHandle('conversation', fence === 0 ? null : `leaf-${fence}`),
    origin: fence === 0 ? 'created' : 'resumed',
    mintedAtFence: fence,
    observedAt: fence
  }
}

it('records the handle of a start whose chat already filled its chain with restarts', () => {
  let providerHandleChain: AgentSessionProviderHandleLink[] = []
  for (let fence = 0; fence < MAX_AGENT_SESSION_PROVIDER_HANDLE_LINKS; fence += 1) {
    providerHandleChain = appendAgentSessionProviderHandleLink(providerHandleChain, link(fence))
  }
  const fence = MAX_AGENT_SESSION_PROVIDER_HANDLE_LINKS
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the transition reads matter here.
  const record = {
    provider: 'claude',
    providerHandleChain,
    lease: { runtimeFence: fence, claimStatus: 'live', provenHandleLinkId: null }
  } as unknown as AgentSessionRecord

  const next = recordAgentSessionProviderHandle({ record, fence, link: link(fence), now: 7 })

  expect(next.providerHandleChain).toHaveLength(MAX_AGENT_SESSION_PROVIDER_HANDLE_LINKS)
  expect(next.providerHandleChain.at(-1)?.linkId).toBe(`link-${fence}`)
  // The lease proves the new head, so the start is ready to take the queued messages.
  expect(next.lease.provenHandleLinkId).toBe(`link-${fence}`)
  expect(next.providerHandleChain[0]?.linkId).toBe('link-0')
})
