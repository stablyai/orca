import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it } from 'vitest'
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
import {
  createMobileAgentMessageSource,
  MobileAgentMessageContext,
  useMobileAgentMessageName,
  useMobileAgentMessageView
} from './mobile-agent-message-context'
import { createMobileAgentSenderStore } from './mobile-agent-sender-store'

const HOST_A = 'host-a\nlocal'
const HOST_B = 'host-b\nlocal'
const HOST_C = 'host-c\nlocal'
const WT = 'repo::/wt'
const NOW = 10_000

const sessionId = (id: string) => createOrcaSessionId(() => id)
const SESSION_OLD = sessionId('11111111-1111-4111-8111-111111111111')
const SESSION_NEW = sessionId('22222222-2222-4222-8222-222222222222')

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

function terminalTab(
  paneKey: string,
  handle: string,
  options: {
    title?: string
    agentType?: 'claude' | 'codex' | 'pi' | 'omp'
    state?: 'working' | 'done'
    restoredUnconfirmed?: boolean
  } = {}
): MobileSessionTab {
  const [parentTabId, leafId] = paneKey.split(':')
  return {
    type: 'terminal',
    id: `${parentTabId}::${leafId}`,
    parentTabId,
    leafId,
    title: options.title ?? 'Worker',
    terminal: handle,
    isActive: false,
    agentStatus: {
      state: options.state ?? 'working',
      prompt: 'work',
      agentType: options.agentType ?? 'codex',
      paneKey,
      terminalHandle: handle,
      updatedAt: NOW - 100,
      stateStartedAt: NOW - 500,
      stateHistory: [],
      ...(options.restoredUnconfirmed ? { restoredUnconfirmed: true } : {})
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

const renderers: ReactTestRenderer[] = []
afterEach(() => {
  for (const r of renderers.splice(0)) {
    act(() => r.unmount())
  }
})

describe('mobile agent message host-published sender identity', () => {
  it('follows /clear canonical successor chat for live name, icon, and status dot', () => {
    const store = createMobileAgentSenderStore()
    const source = createMobileAgentMessageSource(HOST_A, WT, store)
    const oldSender = senderOf(`orca_session_id:${SESSION_OLD}`, {
      name: 'Old Name',
      orcaSessionId: SESSION_OLD
    })
    source.update([chatTab(SESSION_NEW, 'Fresh After Clear', 'gemini', 'working')], [], NOW)
    store.applySessionTabsResult(HOST_A, {
      worktree: WT,
      agentSenderAssociations: pub([
        {
          identity: `orca_session_id:${SESSION_OLD}`,
          paneKey: chatPaneKey(SESSION_NEW),
          worktreeId: WT,
          sessionId: SESSION_NEW
        }
      ])
    })

    expect(source.name(oldSender)).toBe('Fresh After Clear')
    expect(source.view(oldSender)).toEqual({ agentType: 'gemini', dot: 'working' })
  })

  it('resolves restart, reopened workers, Started worker provenance, and dispatch identity', () => {
    const store = createMobileAgentSenderStore()
    const source = createMobileAgentMessageSource(HOST_A, WT, store)
    const startedSender = senderOf('term_old', {
      name: 'Started Worker',
      agent: 'codex',
      terminalHandle: 'term_old'
    })
    const dispatchSender = senderOf('dispatch:d-reopen', {
      name: 'Reopened Worker',
      agent: 'claude'
    })

    // Restored-unconfirmed terminal after restart suppresses live dot while keeping icon.
    source.update(
      [
        terminalTab('tab-1:leaf-1', 'term_reattached', {
          agentType: 'codex',
          state: 'working',
          restoredUnconfirmed: true
        }),
        terminalTab('tab-2:leaf-2', 'term_reopened', {
          agentType: 'claude',
          state: 'working'
        })
      ],
      [],
      NOW
    )
    store.applySessionTabsResult(HOST_A, {
      worktree: WT,
      agentSenderAssociations: pub([
        {
          identity: 'dispatch:d-started',
          paneKey: 'tab-1:leaf-1',
          worktreeId: WT,
          dispatchActor: true
        },
        {
          identity: 'dispatch:d-reopen',
          paneKey: 'tab-2:leaf-2',
          worktreeId: WT,
          dispatchActor: true
        }
      ])
    })

    expect(source.view(startedSender, 'd-started')).toEqual({ agentType: 'codex' })
    expect(source.view(dispatchSender)).toEqual({ agentType: 'claude', dot: 'working' })

    // Confirmed terminal after restart shows live working dot via Started worker dispatchId.
    source.update(
      [
        terminalTab('tab-1:leaf-1', 'term_reattached', { agentType: 'codex', state: 'working' }),
        terminalTab('tab-2:leaf-2', 'term_reopened', { agentType: 'claude', state: 'working' })
      ],
      [],
      NOW
    )
    expect(source.view(startedSender, 'd-started')).toEqual({
      agentType: 'codex',
      dot: 'working'
    })

    // Withdrawing dispatchActor (worker settled / respawned) removes live dot, keeps saved kind.
    store.applySessionTabsResult(HOST_A, {
      worktree: WT,
      agentSenderAssociations: pub([
        { identity: 'dispatch:d-started', paneKey: 'tab-1:leaf-1', worktreeId: WT },
        { identity: 'dispatch:d-reopen', paneKey: 'tab-2:leaf-2', worktreeId: WT }
      ])
    })
    expect(source.view(startedSender, 'd-started')).toEqual({ agentType: 'codex' })
    expect(source.view(dispatchSender)).toEqual({ agentType: 'claude' })
  })

  it('distinguishes absent old-host fallback from authoritative empty/miss and vetoes replaced kinds', () => {
    const store = createMobileAgentSenderStore()
    const source = createMobileAgentMessageSource(HOST_A, WT, store)
    const chatSender = senderOf(`orca_session_id:${SESSION_OLD}`, {
      name: 'Saved Chat',
      agent: 'gemini',
      orcaSessionId: SESSION_OLD
    })
    const termSender = senderOf('term_1', {
      name: 'Saved Codex',
      agent: 'codex',
      terminalHandle: 'term_1'
    })

    // Older host (no publication): legacy lookup finds live chat tab and shows dot.
    source.update(
      [
        chatTab(SESSION_OLD, 'Live Old-Host Chat', 'gemini', 'working'),
        terminalTab('tab-1:leaf-1', 'term_1', { agentType: 'claude', state: 'working' })
      ],
      [],
      NOW
    )
    expect(source.name(chatSender)).toBe('Live Old-Host Chat')
    expect(source.view(chatSender)).toEqual({ agentType: 'gemini', dot: 'working' })
    // Replaced terminal (claude running where codex was saved) keeps saved icon and no dot.
    expect(source.view(termSender)).toEqual({ agentType: 'codex' })

    // Present empty publication is authoritative: must NOT fall back to legacy tabs.
    store.applySessionTabsResult(HOST_A, {
      worktree: WT,
      agentSenderAssociations: pub([])
    })
    expect(source.name(chatSender)).toBe('Saved Chat')
    expect(source.view(chatSender)).toEqual({ agentType: 'gemini' })

    // Compatible agent kinds (pi / omp) are not treated as replaced.
    const piSender = senderOf('dispatch:d-pi', { name: 'Pi Worker', agent: 'pi' })
    source.update(
      [terminalTab('tab-1:leaf-1', 'term_pi', { agentType: 'omp', state: 'working' })],
      [],
      NOW
    )
    store.applySessionTabsResult(HOST_A, {
      worktree: WT,
      agentSenderAssociations: pub([
        { identity: 'dispatch:d-pi', paneKey: 'tab-1:leaf-1', worktreeId: WT, dispatchActor: true }
      ])
    })
    expect(source.view(piSender)).toEqual({ agentType: 'pi', dot: 'working' })
  })

  it('qualifies producing host, principals/attachments, host twins, and ambiguous identities', () => {
    const store = createMobileAgentSenderStore()
    const sourceA = createMobileAgentMessageSource(HOST_A, WT, store)
    const sourceB = createMobileAgentMessageSource(HOST_B, WT, store)
    const twinSender = senderOf(`orca_session_id:${SESSION_OLD}`, {
      name: 'Saved Twin',
      orcaSessionId: SESSION_OLD
    })

    // Host twins: identical worktreeId, sessionId, paneKey, and different live titles/statuses.
    sourceA.update([chatTab(SESSION_OLD, 'Host A Chat', 'claude', 'working')], [], NOW)
    sourceB.update([chatTab(SESSION_OLD, 'Host B Chat', 'gemini', 'done')], [], NOW)
    store.applySessionTabsResult(HOST_A, {
      worktree: WT,
      agentSenderAssociations: pub([
        {
          identity: `orca_session_id:${SESSION_OLD}`,
          paneKey: chatPaneKey(SESSION_OLD),
          worktreeId: WT,
          sessionId: SESSION_OLD
        }
      ])
    })
    store.applySessionTabsResult(HOST_B, {
      worktree: WT,
      agentSenderAssociations: pub([
        {
          identity: `orca_session_id:${SESSION_OLD}`,
          paneKey: chatPaneKey(SESSION_OLD),
          worktreeId: WT,
          sessionId: SESSION_OLD
        }
      ])
    })
    expect(sourceA.name(twinSender)).toBe('Host A Chat')
    expect(sourceA.view(twinSender)).toEqual({ agentType: 'claude', dot: 'working' })
    expect(sourceB.name(twinSender)).toBe('Host B Chat')
    expect(sourceB.view(twinSender)).toEqual({ agentType: 'gemini', dot: 'done' })

    // Principal/attachment qualification for federated dispatch.
    const fedSender = senderOf('dispatch:d-fed', { name: 'Remote Worker', agent: 'codex' })
    sourceB.update(
      [
        chatTab(SESSION_OLD, 'Host B Chat', 'gemini', 'done'),
        terminalTab('tab-fed:leaf-1', 'term_fed', { agentType: 'codex', state: 'working' })
      ],
      [],
      NOW
    )
    store.applySessionTabsResult(HOST_A, {
      worktree: WT,
      agentSenderAssociations: pub([], {
        principals: [{ peerFingerprint: 'fp-exec', homePeerFingerprint: 'home-a' }]
      })
    })
    // Wrong homePeerFingerprint does not match.
    store.applySessionTabsResult(HOST_B, {
      worktree: WT,
      agentSenderAssociations: pub([], {
        peerFingerprint: 'fp-exec',
        attachments: [
          {
            identity: 'dispatch:d-fed',
            paneKey: 'tab-fed:leaf-1',
            worktreeId: WT,
            dispatchActor: true,
            homePeerFingerprint: 'home-other'
          }
        ]
      })
    })
    expect(sourceA.view(fedSender)).toEqual({ agentType: 'codex' })

    // Matching principal resolves live worker on executing host B.
    store.applySessionTabsResult(HOST_B, {
      worktree: WT,
      agentSenderAssociations: pub([], {
        peerFingerprint: 'fp-exec',
        attachments: [
          {
            identity: 'dispatch:d-fed',
            paneKey: 'tab-fed:leaf-1',
            worktreeId: WT,
            dispatchActor: true,
            homePeerFingerprint: 'home-a'
          }
        ]
      })
    })
    expect(sourceA.view(fedSender)).toEqual({ agentType: 'codex', dot: 'working' })

    // Second executing host claiming same peerFingerprint + homePeerFingerprint makes it ambiguous.
    store.applySessionTabsResult(HOST_C, {
      worktree: WT,
      agentSenderAssociations: pub([], {
        peerFingerprint: 'fp-exec',
        attachments: [
          {
            identity: 'dispatch:d-fed',
            paneKey: 'tab-fed:leaf-2',
            worktreeId: WT,
            dispatchActor: true,
            homePeerFingerprint: 'home-a'
          }
        ]
      })
    })
    expect(sourceA.view(fedSender)).toEqual({ agentType: 'codex' })

    // Ambiguous primary identity within a host never falls through to secondary terminalHandle.
    const dualSender = senderOf('term_ok', {
      name: 'Dual',
      agent: 'codex',
      terminalHandle: 'term_ok'
    })
    store.applyPublication(
      HOST_A,
      'wt-1',
      pub([
        { identity: 'dispatch:d-ambig', paneKey: 'p1:l1', worktreeId: 'wt-1', dispatchActor: true },
        { identity: 'term_ok', paneKey: 'p1:l1', worktreeId: 'wt-1' }
      ])
    )
    store.applyPublication(
      HOST_A,
      'wt-2',
      pub([
        { identity: 'dispatch:d-ambig', paneKey: 'p2:l2', worktreeId: 'wt-2', dispatchActor: true }
      ])
    )
    expect(store.resolve(HOST_A, dualSender, 'd-ambig')).toEqual({ kind: 'ambiguous' })
  })

  it('orders publications by epoch/revision, keeps delta-omitted frames, and handles scope removal', () => {
    const store = createMobileAgentSenderStore()
    const source = createMobileAgentMessageSource(HOST_A, WT, store)
    const sender = senderOf(`orca_session_id:${SESSION_OLD}`, {
      name: 'Saved',
      agent: 'claude',
      orcaSessionId: SESSION_OLD
    })
    source.update([chatTab(SESSION_OLD, 'Live Chat', 'claude', 'working')], [], NOW)

    const row: AgentSenderAssociation = {
      identity: `orca_session_id:${SESSION_OLD}`,
      paneKey: chatPaneKey(SESSION_OLD),
      worktreeId: WT,
      sessionId: SESSION_OLD
    }
    store.applySessionTabsResult(HOST_A, {
      worktree: WT,
      agentSenderAssociations: pub([row], { epoch: 'e1', revision: 5 })
    })
    const afterRev5 = store.publicationsSnapshotForTest()
    expect(source.view(sender)).toEqual({ agentType: 'claude', dot: 'working' })

    // Older revision in same epoch is ignored.
    expect(
      store.applySessionTabsResult(HOST_A, {
        worktree: WT,
        agentSenderAssociations: pub([], { epoch: 'e1', revision: 4 })
      })
    ).toBe(false)
    expect(store.publicationsSnapshotForTest()).toBe(afterRev5)

    // Newer revision with identical content keeps stored publication identity.
    expect(
      store.applySessionTabsResult(HOST_A, {
        worktree: WT,
        agentSenderAssociations: pub([{ ...row }], { epoch: 'e1', revision: 6 })
      })
    ).toBe(false)
    expect(store.publicationsSnapshotForTest()).toBe(afterRev5)

    // Delta-omitted frame (no agentSenderAssociations, not removed) keeps stored publication.
    expect(store.applySessionTabsResult(HOST_A, { worktree: WT })).toBe(false)
    expect(source.view(sender)).toEqual({ agentType: 'claude', dot: 'working' })

    // New epoch replaces even at lower revision number.
    expect(
      store.applySessionTabsResult(HOST_A, {
        worktree: WT,
        agentSenderAssociations: pub([], { epoch: 'e2', revision: 1 })
      })
    ).toBe(true)
    expect(source.view(sender)).toEqual({ agentType: 'claude' })

    // Worktree removal drops only that scope and keeps host authoritative (no legacy fallback).
    expect(store.applySessionTabsResult(HOST_A, { worktree: WT, removed: true })).toBe(true)
    expect(store.hasPublication(HOST_A)).toBe(true)
    expect(source.view(sender)).toEqual({ agentType: 'claude' })
  })

  it.each([100, 1000])(
    'bounds indexing and isolates unaffected card renders at %i senders',
    (n) => {
      const store = createMobileAgentSenderStore()
      const source = createMobileAgentMessageSource(HOST_A, WT, store)
      const rows: AgentSenderAssociation[] = Array.from({ length: n }, (_, i) => ({
        identity: `dispatch:d-${i}`,
        paneKey: `tab-${i}:leaf-${i}`,
        worktreeId: WT,
        dispatchActor: true
      }))
      const tabs: MobileSessionTab[] = Array.from({ length: n }, (_, i) =>
        terminalTab(`tab-${i}:leaf-${i}`, `term_${i}`, {
          title: `Worker ${i}`,
          agentType: 'codex',
          state: 'done'
        })
      )
      source.update(tabs, [], NOW)
      store.applySessionTabsResult(HOST_A, {
        worktree: WT,
        agentSenderAssociations: pub(rows, { epoch: 'scale', revision: 1 })
      })

      const beforeIndex = store.indexWorkForTest().joins
      const senders = Array.from({ length: 50 }, (_, i) =>
        senderOf(`dispatch:d-${i}`, { name: `Sender ${i}`, agent: 'codex' })
      )
      for (let i = 0; i < n; i++) {
        expect(store.resolve(HOST_A, senderOf(`dispatch:d-${i}`)).kind).toBe('located')
      }
      // Single index pass over n rows (place + draft insert = 2n joins), zero extra work on reads.
      const afterBuild = store.indexWorkForTest().joins
      expect(afterBuild - beforeIndex).toBe(2 * n)
      for (let i = 0; i < n; i++) {
        store.resolve(HOST_A, senderOf(`dispatch:d-${i}`))
      }
      expect(store.indexWorkForTest().joins).toBe(afterBuild)

      let totalRenders = 0
      const latestViews: ReturnType<typeof useMobileAgentMessageView>[] = []
      function CardProbe({ index }: { index: number }): null {
        totalRenders++
        useMobileAgentMessageName(senders[index])
        latestViews[index] = useMobileAgentMessageView(senders[index])
        return null
      }
      let renderer!: ReactTestRenderer
      act(() => {
        renderer = create(
          createElement(
            MobileAgentMessageContext.Provider,
            { value: source },
            senders.map((_, i) => createElement(CardProbe, { key: i, index: i }))
          )
        )
      })
      renderers.push(renderer)
      expect(latestViews[0]).toEqual({ agentType: 'codex', dot: 'done' })

      const rendersFor = (mutate: () => void): number => {
        const before = totalRenders
        act(mutate)
        return totalRenders - before
      }

      // Same revision re-delivered: 0 renders, 0 joins.
      expect(
        rendersFor(() => {
          store.applySessionTabsResult(HOST_A, {
            worktree: WT,
            agentSenderAssociations: pub(rows, { epoch: 'scale', revision: 1 })
          })
        })
      ).toBe(0)
      expect(store.indexWorkForTest().joins).toBe(afterBuild)

      // Unrelated host update: 0 renders on HOST_A cards.
      expect(
        rendersFor(() => {
          store.applySessionTabsResult(HOST_B, {
            worktree: 'other-wt',
            agentSenderAssociations: pub(
              [
                {
                  identity: 'dispatch:other',
                  paneKey: 'other:leaf',
                  worktreeId: 'other-wt',
                  dispatchActor: true
                }
              ],
              { epoch: 'other', revision: 1 }
            )
          })
        })
      ).toBe(0)

      // Tab status changes on sender 0 only: 1 render (card 0 alone), 0 publication joins.
      const joinsBeforeStatus = store.indexWorkForTest().joins
      expect(
        rendersFor(() => {
          const updatedTabs = tabs.map((tab, i) =>
            i === 0
              ? terminalTab('tab-0:leaf-0', 'term_0', { agentType: 'codex', state: 'working' })
              : tab
          )
          source.update(updatedTabs, [], NOW)
        })
      ).toBe(1)
      expect(latestViews[0]).toEqual({ agentType: 'codex', dot: 'working' })
      expect(store.indexWorkForTest().joins).toBe(joinsBeforeStatus)

      // Unmounted sender (index n - 1) changes on HOST_A: 0 renders on the 50 mounted cards.
      expect(
        rendersFor(() => {
          const moved = rows.map((row, i) =>
            i === n - 1 ? { ...row, paneKey: 'tab-moved:leaf-moved' } : row
          )
          store.applySessionTabsResult(HOST_A, {
            worktree: WT,
            agentSenderAssociations: pub(moved, { epoch: 'scale', revision: 2 })
          })
        })
      ).toBe(0)

      // Sender 0 leaves publication: only card 0 re-renders and drops its live dot.
      expect(
        rendersFor(() => {
          store.applySessionTabsResult(HOST_A, {
            worktree: WT,
            agentSenderAssociations: pub(rows.slice(1), { epoch: 'scale', revision: 3 })
          })
        })
      ).toBe(1)
      expect(latestViews[0]).toEqual({ agentType: 'codex' })
    }
  )
})
