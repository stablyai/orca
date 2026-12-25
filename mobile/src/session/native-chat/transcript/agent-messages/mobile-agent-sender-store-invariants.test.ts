import { describe, expect, it } from 'vitest'
import {
  createOrcaSessionId,
  type OrcaSessionId
} from '../../../../../../src/shared/agent-session/identity/orca-session-address'
import type { AgentMessageSender } from '../../../../../../src/shared/agent-session/journal/agent-session-message-source'
import { chatPaneKey } from '../../../../../../src/shared/agent-session/view/structured-agent-session-projection'
import type {
  AgentSenderAssociation,
  AgentSenderPublication
} from '../../../../../../src/shared/orchestration/mailbox/agent-sender-associations'
import type { MobileSessionTab } from '../../../tabs/mobile-session-tabs'
import { createMobileAgentMessageSource } from './mobile-agent-message-context'
import { createMobileAgentSenderStore } from './mobile-agent-sender-store'

const HOST_A = 'host-a\nlocal'
const WT = 'repo::/wt'
const NOW = 10_000

const SESSION_OLD = createOrcaSessionId(() => '11111111-1111-4111-8111-111111111111')

let revisionCounter = 1
function pub(
  associations: AgentSenderAssociation[] = [],
  options: {
    epoch?: string
    revision?: number
    peerFingerprint?: string
    principals?: AgentSenderPublication['principals']
    attachments?: AgentSenderPublication['attachments']
  } = {}
): AgentSenderPublication {
  return {
    associations,
    principals: options.principals ?? [],
    attachments: options.attachments ?? [],
    ...(options.peerFingerprint ? { peerFingerprint: options.peerFingerprint } : {}),
    revision: {
      epoch: options.epoch ?? 'epoch-1',
      revision: options.revision ?? revisionCounter++
    }
  }
}

function chatTab(
  id: OrcaSessionId,
  title: string,
  agent: 'claude' | 'codex' | 'gemini' = 'claude',
  state: 'working' | 'done' | 'waiting' | 'blocked' = 'working'
): MobileSessionTab {
  return {
    type: 'agent-session',
    id: `chat-${id}`,
    title,
    sessionId: id,
    agent,
    isActive: false,
    chatStatus: {
      state,
      updatedAt: NOW - 100
    }
  }
}

function senderOf(
  address: string,
  options: {
    name?: string | null
    agent?: 'claude' | 'codex' | 'gemini' | 'pi'
    orcaSessionId?: OrcaSessionId | null
    terminalHandle?: string | null
  } = {}
): AgentMessageSender {
  return {
    party: {
      address,
      orcaSessionId: options.orcaSessionId ?? null,
      terminalHandle: options.terminalHandle ?? null
    },
    name: options.name ?? null,
    ...(options.agent ? { agent: options.agent } : {})
  }
}

describe('mobile agent sender store invariants', () => {
  it('rejects malformed association, principal, and attachment rows without throwing or mutating state', () => {
    const store = createMobileAgentSenderStore()
    const source = createMobileAgentMessageSource(HOST_A, WT, store)
    const sender = senderOf(`orca_session_id:${SESSION_OLD}`, {
      name: 'Saved Chat',
      agent: 'claude',
      orcaSessionId: SESSION_OLD
    })
    source.update([chatTab(SESSION_OLD, 'Live Chat', 'claude', 'working')], [], NOW)
    const unsubscribe = source.subscribeFor(sender, undefined, () => {})

    const validRow: AgentSenderAssociation = {
      identity: `orca_session_id:${SESSION_OLD}`,
      paneKey: chatPaneKey(SESSION_OLD),
      worktreeId: WT,
      sessionId: SESSION_OLD
    }
    const sparseAssociations: unknown[] = []
    sparseAssociations.length = 1
    const malformedPayloads: unknown[] = [
      {
        associations: [null],
        principals: [],
        attachments: [],
        revision: { epoch: 'e1', revision: 1 }
      },
      {
        associations: [{ identity: 'id', paneKey: 42, worktreeId: WT }],
        principals: [],
        attachments: [],
        revision: { epoch: 'e1', revision: 1 }
      },
      {
        associations: [{ ...validRow, dispatchActor: false }],
        principals: [],
        attachments: [],
        revision: { epoch: 'e1', revision: 1 }
      },
      {
        associations: [{ ...validRow, sessionId: 123 }],
        principals: [],
        attachments: [],
        revision: { epoch: 'e1', revision: 1 }
      },
      {
        associations: sparseAssociations,
        principals: [],
        attachments: [],
        revision: { epoch: 'e1', revision: 1 }
      },
      {
        associations: [],
        principals: [null],
        attachments: [],
        revision: { epoch: 'e1', revision: 1 }
      },
      {
        associations: [],
        principals: [{ peerFingerprint: 'fp-1' }],
        attachments: [],
        revision: { epoch: 'e1', revision: 1 }
      },
      {
        associations: [],
        principals: [],
        attachments: [null],
        revision: { epoch: 'e1', revision: 1 }
      },
      {
        associations: [],
        principals: [],
        attachments: [validRow],
        revision: { epoch: 'e1', revision: 1 }
      },
      {
        associations: [],
        principals: [],
        attachments: [],
        peerFingerprint: 123,
        revision: { epoch: 'e1', revision: 1 }
      }
    ]

    for (const payload of malformedPayloads) {
      expect(() =>
        store.applySessionTabsResult(HOST_A, {
          worktree: WT,
          agentSenderAssociations: payload
        })
      ).not.toThrow()
      expect(
        store.applySessionTabsResult(HOST_A, {
          worktree: WT,
          agentSenderAssociations: payload
        })
      ).toBe(false)
    }
    expect(store.hasPublication(HOST_A)).toBe(false)

    // Existing valid publication survives subsequent malformed frames untouched.
    expect(
      store.applySessionTabsResult(HOST_A, {
        worktree: WT,
        agentSenderAssociations: pub([validRow], { epoch: 'e1', revision: 1 })
      })
    ).toBe(true)
    expect(
      store.applySessionTabsResult(HOST_A, {
        worktree: WT,
        agentSenderAssociations: {
          associations: [null],
          principals: [],
          attachments: [],
          revision: { epoch: 'e1', revision: 2 }
        }
      })
    ).toBe(false)
    expect(source.view(sender)).toEqual({ agentType: 'claude', dot: 'working' })

    // Prototype-named worktree scopes are rejected without throwing on both publication and omission paths.
    for (const unsafeWorktree of ['constructor', '__proto__', 'toString']) {
      expect(() =>
        store.applySessionTabsResult(HOST_A, {
          worktree: unsafeWorktree,
          agentSenderAssociations: pub([validRow], { epoch: 'e1', revision: 3 })
        })
      ).not.toThrow()
      expect(
        store.applySessionTabsResult(HOST_A, {
          worktree: unsafeWorktree,
          agentSenderAssociationsOmitted: { epoch: 'e1', revision: 4 }
        })
      ).toBe(false)
    }

    // Repeated malformed list replies during a pending sync retire the omission and clear stale senders.
    store.applySessionTabsResult(
      HOST_A,
      { worktree: WT, agentSenderAssociationsOmitted: { epoch: 'e1', revision: 5 } },
      'stream'
    )
    expect(store.needsSenderSync(HOST_A, WT)).toBe(true)
    const badList = {
      worktree: WT,
      agentSenderAssociations: {
        associations: [null],
        principals: [],
        attachments: [],
        revision: { epoch: 'e1', revision: 5 }
      }
    }
    expect(store.applySessionTabsResult(HOST_A, badList, 'list')).toBe(false)
    expect(store.applySessionTabsResult(HOST_A, badList, 'list')).toBe(false)
    expect(store.applySessionTabsResult(HOST_A, badList, 'list')).toBe(true)
    expect(store.needsSenderSync(HOST_A, WT)).toBe(false)
    expect(source.view(sender)).toEqual({ agentType: 'claude' })

    unsubscribe()
    source.dispose()
  })
})
