import { describe, expect, it } from 'vitest'
import type {
  AgentSessionProviderHandle,
  AgentSessionProviderHandleLink
} from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  agentSessionProviderHandleKey,
  agentSessionProviderHandleRoot
} from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { HERMES_ACP_DIALECT } from '../../acp-dialects/hermes-dialect'
import { resolveAcpLaunchResume } from './acp-session-reopen-failure'

const handle = (nativeId: string, resumeCursor: string): AgentSessionProviderHandle => ({
  transport: 'acp',
  agent: 'hermes',
  nativeId,
  resumeCursor
})

function link(
  linkId: string,
  origin: AgentSessionProviderHandleLink['origin'],
  h: AgentSessionProviderHandle,
  mintedAtFence: number,
  extra: Partial<AgentSessionProviderHandleLink> = {}
): AgentSessionProviderHandleLink {
  return { linkId, handle: h, origin, mintedAtFence, observedAt: mintedAtFence, ...extra }
}

const savedSession = {
  hasProviderTurn: async () => false,
  hasRecordedItem: async () => false
}

async function resolvedAdopted(providerHandleChain: AgentSessionProviderHandleLink[]) {
  const resume = await resolveAcpLaunchResume({
    agent: 'hermes',
    sessionId: 'chat-1',
    dialect: HERMES_ACP_DIALECT,
    providerHandleChain,
    savedSession
  })
  return resume?.adopted
}

describe('resolveAcpLaunchResume keeps adoption only at the chain root', () => {
  it('marks an adopted session across two successive same-root reopens', async () => {
    const first = handle('hermes-native-1', 'cursor-1')
    const chain = [
      link('l1', 'adopted', first, 1),
      link('l2', 'resumed', handle('hermes-native-1', 'cursor-2'), 2),
      link('l3', 'resumed', handle('hermes-native-1', 'cursor-3'), 3)
    ]
    expect(await resolvedAdopted(chain)).toBe(true)
  })

  it('does not mark a fresh created session that was later reopened', async () => {
    const chain = [
      link('l1', 'created', handle('hermes-native-1', 'cursor-1'), 1),
      link('l2', 'resumed', handle('hermes-native-1', 'cursor-2'), 2)
    ]
    expect(await resolvedAdopted(chain)).toBeUndefined()
  })

  it('stops marking a session once it is forked into a new root', async () => {
    const first = handle('hermes-native-1', 'cursor-1')
    const chain = [
      link('l1', 'adopted', first, 1),
      link('l2', 'forked', handle('hermes-native-2', 'cursor-2'), 2, {
        forkedFromKey: agentSessionProviderHandleKey(first)
      }),
      link('l3', 'resumed', handle('hermes-native-2', 'cursor-3'), 3)
    ]
    expect(await resolvedAdopted(chain)).toBeUndefined()
  })

  it('stops marking a session once a replacement creates a new root', async () => {
    const first = handle('hermes-native-1', 'cursor-1')
    const chain = [
      link('l1', 'adopted', first, 1),
      link('l2', 'created', handle('hermes-native-2', 'cursor-2'), 2, {
        replaces: {
          key: agentSessionProviderHandleKey(first),
          reason: 'restore-failed',
          replacedAt: 2
        }
      }),
      link('l3', 'resumed', handle('hermes-native-2', 'cursor-3'), 3)
    ]
    expect(agentSessionProviderHandleRoot(chain[2]!.handle)).not.toBe(
      agentSessionProviderHandleRoot(first)
    )
    expect(await resolvedAdopted(chain)).toBeUndefined()
  })
})
