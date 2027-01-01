import { describe, expect, it } from 'vitest'
import {
  MAX_AGENT_SESSION_PROVIDER_HANDLE_LINKS,
  agentSessionProviderHandleChainFitsFork,
  appendAgentSessionProviderHandleLink,
  decodePersistedAgentSessionProviderHandleChain,
  encodePersistedAgentSessionProviderHandleChain,
  isAgentSessionProviderHandleChain,
  type AgentSessionProviderHandleLink
} from './agent-session-provider-handle'
import {
  agentSessionProviderHandleKey,
  claudeProviderHandle
} from './agent-session-provider-handle-encoding'

function created(fence: number, leaf: string | null = null): AgentSessionProviderHandleLink {
  return {
    linkId: `created-${fence}`,
    handle: claudeProviderHandle('conversation-0', leaf),
    origin: 'created',
    mintedAtFence: fence,
    observedAt: fence
  }
}

function resumed(
  fence: number,
  leaf: string | null = `leaf-${fence}`,
  conversation = 'conversation-0',
  linkId = `resumed-${fence}`
): AgentSessionProviderHandleLink {
  return {
    linkId,
    handle: claudeProviderHandle(conversation, leaf),
    origin: 'resumed',
    mintedAtFence: fence,
    observedAt: fence
  }
}

function forked(
  fence: number,
  conversation: string,
  from: AgentSessionProviderHandleLink
): AgentSessionProviderHandleLink {
  return {
    linkId: `forked-${fence}`,
    handle: claudeProviderHandle(conversation, null),
    origin: 'forked',
    mintedAtFence: fence,
    observedAt: fence,
    forkedFromKey: agentSessionProviderHandleKey(from.handle)
  }
}

function chainOf(links: readonly AgentSessionProviderHandleLink[]) {
  return links.reduce<AgentSessionProviderHandleLink[]>(
    (chain, link) => appendAgentSessionProviderHandleLink(chain, link),
    []
  )
}

/** One creation and a resume for every later restart, as a long-lived chat records them. */
function restartedChain(length: number): AgentSessionProviderHandleLink[] {
  return chainOf([
    created(0),
    ...Array.from({ length: length - 1 }, (_, index) => resumed(index + 1))
  ])
}

describe('provider handle chain at its cap', () => {
  it('accepts the next resume of a chat restarted until its chain is full', () => {
    const full = restartedChain(MAX_AGENT_SESSION_PROVIDER_HANDLE_LINKS)
    const fence = MAX_AGENT_SESSION_PROVIDER_HANDLE_LINKS
    const next = appendAgentSessionProviderHandleLink(full, resumed(fence))
    expect(next).toHaveLength(MAX_AGENT_SESSION_PROVIDER_HANDLE_LINKS)
    expect(next[0]).toEqual(full[0])
    expect(next.at(-1)?.linkId).toBe(`resumed-${fence}`)
    // The oldest repeated resume made room; every other link is kept in order.
    expect(next.map((link) => link.linkId)).toEqual([
      'created-0',
      ...full.slice(2).map((link) => link.linkId),
      `resumed-${fence}`
    ])
    expect(isAgentSessionProviderHandleChain(next)).toBe(true)
  })

  it('keeps a fork and the link it was forked from', () => {
    const base = restartedChain(3)
    const fork = forked(3, 'conversation-1', base.at(-1)!)
    const resumes = Array.from(
      { length: MAX_AGENT_SESSION_PROVIDER_HANDLE_LINKS - 4 },
      (_, index) => resumed(index + 4, `leaf-${index + 4}`, 'conversation-1')
    )
    const full = chainOf([...base, fork, ...resumes])
    expect(full).toHaveLength(MAX_AGENT_SESSION_PROVIDER_HANDLE_LINKS)
    const fence = MAX_AGENT_SESSION_PROVIDER_HANDLE_LINKS
    const next = appendAgentSessionProviderHandleLink(
      full,
      resumed(fence, `leaf-${fence}`, 'conversation-1')
    )
    // `resumed-1` goes: `resumed-2` follows it. `resumed-2` stays: the fork names it.
    expect(next.slice(0, 4).map((link) => link.linkId)).toEqual([
      'created-0',
      'resumed-2',
      'forked-3',
      'resumed-4'
    ])
    expect(isAgentSessionProviderHandleChain(next)).toBe(true)
  })

  it('allows forks only while the chat could still start after one', () => {
    let chain: AgentSessionProviderHandleLink[] = [created(0)]
    const restart = () => {
      const { nativeId } = chain.at(-1)!.handle
      const fence = chain.at(-1)!.mintedAtFence + 1
      chain = appendAgentSessionProviderHandleLink(chain, {
        ...resumed(fence),
        handle: { ...chain.at(-1)!.handle, nativeId }
      })
    }
    for (let copies = 0; agentSessionProviderHandleChainFitsFork(chain); copies += 1) {
      expect(copies).toBeLessThan(MAX_AGENT_SESSION_PROVIDER_HANDLE_LINKS)
      const head = chain.at(-1)!
      chain = appendAgentSessionProviderHandleLink(
        chain,
        forked(head.mintedAtFence + 1, `copy-${copies}`, head)
      )
      restart()
    }
    expect(chain.length).toBeGreaterThanOrEqual(MAX_AGENT_SESSION_PROVIDER_HANDLE_LINKS - 1)
    restart()
    restart()
    // Plain restarts alone never use the room up.
    const restarted = restartedChain(MAX_AGENT_SESSION_PROVIDER_HANDLE_LINKS)
    expect(agentSessionProviderHandleChainFitsFork(restarted)).toBe(true)
  })

  it('never leaves two neighbours that read as one retried resume', () => {
    const full = chainOf([
      created(1, 'leaf-a'),
      resumed(1, 'leaf-b', 'conversation-0', 'resumed-b'),
      resumed(1, 'leaf-a', 'conversation-0', 'resumed-a'),
      ...Array.from({ length: MAX_AGENT_SESSION_PROVIDER_HANDLE_LINKS - 3 }, (_, index) =>
        resumed(index + 2)
      )
    ])
    expect(full).toHaveLength(MAX_AGENT_SESSION_PROVIDER_HANDLE_LINKS)
    const fence = MAX_AGENT_SESSION_PROVIDER_HANDLE_LINKS
    const next = appendAgentSessionProviderHandleLink(full, resumed(fence))
    // Dropping `resumed-b` would put two equal handles at one fence side by side.
    expect(next.slice(0, 3).map((link) => link.linkId)).toEqual([
      'created-1',
      'resumed-b',
      'resumed-2'
    ])
    expect(isAgentSessionProviderHandleChain(next)).toBe(true)
  })

  it('still refuses a full chain that holds only identity changes', () => {
    const links: AgentSessionProviderHandleLink[] = [created(0)]
    for (let fence = 1; fence < MAX_AGENT_SESSION_PROVIDER_HANDLE_LINKS; fence += 1) {
      links.push(forked(fence, `conversation-${fence}`, links.at(-1)!))
    }
    const full = chainOf(links)
    const fence = MAX_AGENT_SESSION_PROVIDER_HANDLE_LINKS
    expect(() =>
      appendAgentSessionProviderHandleLink(
        full,
        forked(fence, `conversation-${fence}`, full.at(-1)!)
      )
    ).toThrow('agent_session_provider_handle_chain_overflow')
    // A resume has nothing to displace either: no fork may go to make room for it.
    expect(() =>
      appendAgentSessionProviderHandleLink(full, resumed(fence, null, `conversation-${fence - 1}`))
    ).toThrow('agent_session_provider_handle_chain_overflow')
  })

  it('accepts a legacy Claude fork key whose serialized sessionId and leafUuid exceed 512 chars', () => {
    const longOrigin: AgentSessionProviderHandleLink = {
      linkId: 'created-long',
      handle: claudeProviderHandle('s'.repeat(300), 'l'.repeat(300)),
      origin: 'created',
      mintedAtFence: 0,
      observedAt: 0
    }
    const longKey = agentSessionProviderHandleKey(longOrigin.handle)
    expect(longKey.length).toBeGreaterThan(512)
    const chain = appendAgentSessionProviderHandleLink([longOrigin], {
      linkId: 'forked-long',
      handle: claudeProviderHandle('next-conversation', null),
      origin: 'forked',
      mintedAtFence: 1,
      observedAt: 1,
      forkedFromKey: longKey
    })
    expect(isAgentSessionProviderHandleChain(chain)).toBe(true)
  })
})

describe('legacy acp/muse to muse-msp transport migration', () => {
  const legacyMuse: AgentSessionProviderHandleLink = {
    linkId: 'acp-muse-1',
    handle: { transport: 'acp', agent: 'muse', nativeId: 'muse-s1' },
    origin: 'created',
    mintedAtFence: 1,
    observedAt: 100
  }

  it('continues a legacy acp/muse chat on muse-msp with the same nativeId and round-trips through persistence', () => {
    const resumedMsp: AgentSessionProviderHandleLink = {
      linkId: 'muse-msp-2',
      handle: {
        transport: 'muse-msp',
        agent: 'muse',
        nativeId: 'muse-s1',
        resumeCursor: 'cur-2'
      },
      origin: 'resumed',
      mintedAtFence: 2,
      observedAt: 200
    }
    const migrated = appendAgentSessionProviderHandleLink([legacyMuse], resumedMsp)
    expect(migrated).toEqual([legacyMuse, resumedMsp])
    expect(isAgentSessionProviderHandleChain(migrated)).toBe(true)

    const stored = JSON.parse(
      JSON.stringify(encodePersistedAgentSessionProviderHandleChain(migrated))
    )
    expect(decodePersistedAgentSessionProviderHandleChain(stored)).toEqual(migrated)

    // Subsequent muse-msp resumes extend the migrated chain normally.
    const nextResumed: AgentSessionProviderHandleLink = {
      linkId: 'muse-msp-3',
      handle: {
        transport: 'muse-msp',
        agent: 'muse',
        nativeId: 'muse-s1',
        resumeCursor: 'cur-3'
      },
      origin: 'resumed',
      mintedAtFence: 3,
      observedAt: 300
    }
    expect(appendAgentSessionProviderHandleLink(migrated, nextResumed)).toEqual([
      legacyMuse,
      resumedMsp,
      nextResumed
    ])
  })

  it('accepts replacing a lost legacy acp/muse session with a new muse-msp creation', () => {
    const replacement: AgentSessionProviderHandleLink = {
      linkId: 'muse-msp-replace',
      handle: {
        transport: 'muse-msp',
        agent: 'muse',
        nativeId: 'muse-s2',
        resumeCursor: 'cur-1'
      },
      origin: 'created',
      mintedAtFence: 2,
      observedAt: 200,
      replaces: {
        key: agentSessionProviderHandleKey(legacyMuse.handle),
        reason: 'restore-failed',
        replacedAt: 200
      }
    }
    const chain = appendAgentSessionProviderHandleLink([legacyMuse], replacement)
    expect(isAgentSessionProviderHandleChain(chain)).toBe(true)
    const stored = JSON.parse(JSON.stringify(encodePersistedAgentSessionProviderHandleChain(chain)))
    expect(decodePersistedAgentSessionProviderHandleChain(stored)).toEqual(chain)
  })

  it('rejects forked nativeId as resume and strictly rejects incompatible transport or agent changes', () => {
    expect(() =>
      appendAgentSessionProviderHandleLink([legacyMuse], {
        linkId: 'muse-msp-different-id',
        handle: { transport: 'muse-msp', agent: 'muse', nativeId: 'muse-other' },
        origin: 'resumed',
        mintedAtFence: 2,
        observedAt: 200
      })
    ).toThrow('agent_session_provider_handle_forked')

    // Reverse direction (muse-msp -> acp) stays rejected.
    const mspOrigin: AgentSessionProviderHandleLink = {
      linkId: 'muse-msp-1',
      handle: { transport: 'muse-msp', agent: 'muse', nativeId: 'muse-s1' },
      origin: 'created',
      mintedAtFence: 1,
      observedAt: 100
    }
    expect(() =>
      appendAgentSessionProviderHandleLink([mspOrigin], {
        linkId: 'acp-back',
        handle: { transport: 'acp', agent: 'muse', nativeId: 'muse-s1' },
        origin: 'resumed',
        mintedAtFence: 2,
        observedAt: 200
      })
    ).toThrow('agent_session_provider_handle_provider_mismatch')

    // Other agents and transports remain strictly rejected.
    const grokOrigin: AgentSessionProviderHandleLink = {
      linkId: 'acp-grok-1',
      handle: { transport: 'acp', agent: 'grok', nativeId: 'g-1' },
      origin: 'created',
      mintedAtFence: 1,
      observedAt: 100
    }
    expect(() =>
      appendAgentSessionProviderHandleLink([grokOrigin], {
        linkId: 'msp-grok-2',
        handle: { transport: 'muse-msp', agent: 'grok', nativeId: 'g-1' },
        origin: 'resumed',
        mintedAtFence: 2,
        observedAt: 200
      })
    ).toThrow('agent_session_provider_handle_provider_mismatch')

    expect(() =>
      appendAgentSessionProviderHandleLink([legacyMuse], {
        linkId: 'jsonl-muse-2',
        handle: { transport: 'jsonl-rpc', agent: 'muse', nativeId: 'muse-s1' },
        origin: 'resumed',
        mintedAtFence: 2,
        observedAt: 200
      })
    ).toThrow('agent_session_provider_handle_provider_mismatch')
  })
})
