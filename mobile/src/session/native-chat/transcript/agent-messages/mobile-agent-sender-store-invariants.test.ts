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
const HOST_B = 'host-b\nlocal'
const WT = 'repo::/wt'
const NOW = 10_000

const SESSION_OLD = createOrcaSessionId(() => '11111111-1111-4111-8111-111111111111')
const SESSION_NEW = createOrcaSessionId(() => '22222222-2222-4222-8222-222222222222')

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

  it('notifies same-host cross-worktree sender cards on live title/status updates and disposal without a revision change', () => {
    const store = createMobileAgentSenderStore()
    const wtCard = 'repo::/wt-card'
    const wtSender = 'repo::/wt-sender'
    const wtOther = 'repo::/wt-other'
    const cardSource = createMobileAgentMessageSource(HOST_A, wtCard, store)
    const senderSource = createMobileAgentMessageSource(HOST_A, wtSender, store)
    const otherSource = createMobileAgentMessageSource(HOST_A, wtOther, store)
    const sender = senderOf(`orca_session_id:${SESSION_OLD}`, {
      name: 'Saved Cross-Worktree',
      agent: 'claude',
      orcaSessionId: SESSION_OLD
    })

    let cardNotifications = 0
    const unsubscribe = cardSource.subscribeFor(sender, undefined, () => {
      cardNotifications += 1
    })

    senderSource.update([chatTab(SESSION_OLD, 'Initial Title', 'claude', 'working')], [], NOW)
    store.applySessionTabsResult(HOST_A, {
      worktree: wtSender,
      agentSenderAssociations: pub(
        [
          {
            identity: `orca_session_id:${SESSION_OLD}`,
            paneKey: chatPaneKey(SESSION_OLD),
            worktreeId: wtSender,
            sessionId: SESSION_OLD
          }
        ],
        { epoch: 'e1', revision: 1 }
      )
    })
    expect(cardSource.name(sender)).toBe('Initial Title')
    expect(cardSource.view(sender)).toEqual({ agentType: 'claude', dot: 'working' })

    // Unrelated worktree live-tab update must not wake this card.
    cardNotifications = 0
    otherSource.update([chatTab(SESSION_NEW, 'Unrelated', 'gemini', 'working')], [], NOW)
    expect(cardNotifications).toBe(0)

    // Title/status-only update on the sender's worktree wakes the card on the other worktree.
    senderSource.update([chatTab(SESSION_OLD, 'Renamed Title', 'claude', 'done')], [], NOW)
    expect(cardNotifications).toBe(1)
    expect(cardSource.name(sender)).toBe('Renamed Title')
    expect(cardSource.view(sender)).toEqual({ agentType: 'claude', dot: 'done' })

    // Disposing the sender's live tab scope also wakes the cross-worktree card to fall back.
    cardNotifications = 0
    senderSource.dispose()
    expect(cardNotifications).toBe(1)
    expect(cardSource.name(sender)).toBe('Saved Cross-Worktree')
    expect(cardSource.view(sender)).toEqual({ agentType: 'claude' })

    unsubscribe()
    cardSource.dispose()
    otherSource.dispose()
  })

  it('evicts publications and omission state on scope release and forgetHost across paired and relayed hosts', () => {
    const store = createMobileAgentSenderStore()
    const wt1 = 'repo::/wt-1'
    const wt2 = 'repo::/wt-2'
    const hostARelayed = 'host-a\nruntime:env-1'
    const owner1 = Symbol('route-1')
    const owner1Duplicate = Symbol('route-1-dup')
    const owner2 = Symbol('route-2')
    const sender1 = senderOf(`orca_session_id:${SESSION_OLD}`, {
      name: 'Saved 1',
      agent: 'claude',
      orcaSessionId: SESSION_OLD
    })
    const sender2 = senderOf(`orca_session_id:${SESSION_NEW}`, {
      name: 'Saved 2',
      agent: 'gemini',
      orcaSessionId: SESSION_NEW
    })

    // Shared ownership keeps scope alive until its last route owner releases it.
    store.retainScope(HOST_A, wt1, owner1)
    store.retainScope(HOST_A, wt1, owner1Duplicate)
    store.retainScope(HOST_A, wt2, owner2)
    store.applySessionTabsResult(HOST_A, {
      worktree: wt1,
      agentSenderAssociations: pub(
        [
          {
            identity: `orca_session_id:${SESSION_OLD}`,
            paneKey: chatPaneKey(SESSION_OLD),
            worktreeId: wt1,
            sessionId: SESSION_OLD
          }
        ],
        { epoch: 'e1', revision: 1 }
      )
    })
    store.applySessionTabsResult(
      HOST_A,
      { worktree: wt1, agentSenderAssociationsOmitted: { epoch: 'e1', revision: 2 } },
      'stream'
    )
    store.applySessionTabsResult(HOST_A, {
      worktree: wt2,
      agentSenderAssociations: pub(
        [
          {
            identity: `orca_session_id:${SESSION_NEW}`,
            paneKey: chatPaneKey(SESSION_NEW),
            worktreeId: wt2,
            sessionId: SESSION_NEW
          }
        ],
        { epoch: 'e1', revision: 1 }
      )
    })

    expect(store.releaseScope(HOST_A, wt1, owner1)).toBe(false)
    expect(store.resolve(HOST_A, sender1).kind).toBe('located')
    expect(store.needsSenderSync(HOST_A, wt1)).toBe(true)

    // Releasing last owner of wt1 evicts wt1 + its omission state while preserving wt2 on HOST_A.
    expect(store.releaseScope(HOST_A, wt1, owner1Duplicate)).toBe(true)
    expect(store.hasPublication(HOST_A)).toBe(true)
    expect(store.needsSenderSync(HOST_A, wt1)).toBe(false)
    expect(store.resolve(HOST_A, sender1)).toEqual({ kind: 'gone', sender: 'chat' })
    expect(store.resolve(HOST_A, sender2).kind).toBe('located')

    // Releasing the last remaining scope/owner on HOST_A evicts the host entry (including any unowned scope).
    store.applySessionTabsResult(HOST_A, {
      worktree: 'repo::/unowned',
      agentSenderAssociations: pub([
        {
          identity: `orca_session_id:${SESSION_OLD}`,
          paneKey: chatPaneKey(SESSION_OLD),
          worktreeId: 'repo::/unowned',
          sessionId: SESSION_OLD
        }
      ])
    })
    store.applySessionTabsResult(
      HOST_A,
      { worktree: 'repo::/unowned', agentSenderAssociationsOmitted: { epoch: 'e1', revision: 99 } },
      'stream'
    )
    expect(store.releaseScope(HOST_A, wt2, owner2)).toBe(true)
    expect(store.hasPublication(HOST_A)).toBe(false)
    expect(store.needsSenderSync(HOST_A, 'repo::/unowned')).toBe(false)
    expect(store.resolve(HOST_A, sender2)).toEqual({ kind: 'legacy' })

    // forgetHost evicts both local and relayed execution hosts for that paired host, and wakes federated cards.
    const fedSource = createMobileAgentMessageSource(HOST_B, wt1, store)
    const fedSender = senderOf('dispatch:d-fed', { name: 'Remote Worker', agent: 'codex' })
    let fedNotifications = 0
    const unsubFed = fedSource.subscribeFor(fedSender, undefined, () => {
      fedNotifications += 1
    })

    store.applySessionTabsResult(HOST_B, {
      worktree: wt1,
      agentSenderAssociations: pub([], {
        principals: [{ peerFingerprint: 'fp-a', homePeerFingerprint: 'home-b' }]
      })
    })
    store.applySessionTabsResult(HOST_A, {
      worktree: wt1,
      agentSenderAssociations: pub([], {
        peerFingerprint: 'fp-a',
        attachments: [
          {
            identity: 'dispatch:d-fed',
            paneKey: 'tab-1:leaf-1',
            worktreeId: wt1,
            dispatchActor: true,
            homePeerFingerprint: 'home-b'
          }
        ]
      })
    })
    store.applySessionTabsResult(hostARelayed, {
      worktree: wt2,
      agentSenderAssociations: pub([
        {
          identity: `orca_session_id:${SESSION_NEW}`,
          paneKey: chatPaneKey(SESSION_NEW),
          worktreeId: wt2,
          sessionId: SESSION_NEW
        }
      ])
    })
    store.applySessionTabsResult(
      hostARelayed,
      { worktree: wt2, agentSenderAssociationsOmitted: { epoch: 'e1', revision: 999 } },
      'stream'
    )
    expect(store.resolve(HOST_B, fedSender).kind).toBe('located')
    expect(store.needsSenderSync(hostARelayed, wt2)).toBe(true)

    fedNotifications = 0
    expect(store.forgetHost('host-a')).toBe(true)
    expect(store.hasPublication(HOST_A)).toBe(false)
    expect(store.hasPublication(hostARelayed)).toBe(false)
    expect(store.needsSenderSync(hostARelayed, wt2)).toBe(false)
    expect(store.hasPublication(HOST_B)).toBe(true)
    expect(fedNotifications).toBe(1)
    expect(store.resolve(HOST_B, fedSender)).toEqual({ kind: 'gone', sender: 'other' })

    // forgetHost preserves active route owners so late frames before unmount still evict on releaseScope.
    const lateOwner = Symbol('late-route')
    store.retainScope(HOST_A, wt1, lateOwner)
    store.forgetHost('host-a')
    store.applySessionTabsResult(HOST_A, {
      worktree: wt1,
      agentSenderAssociations: pub([
        {
          identity: `orca_session_id:${SESSION_OLD}`,
          paneKey: chatPaneKey(SESSION_OLD),
          worktreeId: wt1,
          sessionId: SESSION_OLD
        }
      ])
    })
    expect(store.hasPublication(HOST_A)).toBe(true)
    expect(store.releaseScope(HOST_A, wt1, lateOwner)).toBe(true)
    expect(store.hasPublication(HOST_A)).toBe(false)

    unsubFed()
    fedSource.dispose()
  })
})
