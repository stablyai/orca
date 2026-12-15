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
import { MobileSessionTabsStreamHealth } from '../../../tabs/mobile-session-tabs-stream-health'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../../../transport/rpc/rpc-wire-types'
import { createMobileAgentMessageSource } from './mobile-agent-message-context'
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
    expect(source.view(sender)).toEqual({ agentType: 'claude', dot: 'working' })

    // Older revision in same epoch is ignored.
    expect(
      store.applySessionTabsResult(HOST_A, {
        worktree: WT,
        agentSenderAssociations: pub([], { epoch: 'e1', revision: 4 })
      })
    ).toBe(false)
    expect(source.view(sender)).toEqual({ agentType: 'claude', dot: 'working' })

    // Newer revision with identical content keeps stored publication identity.
    expect(
      store.applySessionTabsResult(HOST_A, {
        worktree: WT,
        agentSenderAssociations: pub([{ ...row }], { epoch: 'e1', revision: 6 })
      })
    ).toBe(false)
    expect(source.view(sender)).toEqual({ agentType: 'claude', dot: 'working' })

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

  it('keeps senders during pending stream omission sync, blocks stale replies, and reconciles via poll despite racing ticks', async () => {
    const store = createMobileAgentSenderStore()
    const source = createMobileAgentMessageSource(HOST_A, WT, store)
    const senderOld = senderOf(`orca_session_id:${SESSION_OLD}`, {
      name: 'Old Chat',
      agent: 'claude',
      orcaSessionId: SESSION_OLD
    })
    const senderNew = senderOf(`orca_session_id:${SESSION_NEW}`, {
      name: 'New Chat',
      agent: 'gemini',
      orcaSessionId: SESSION_NEW
    })
    const liveTabs = [
      chatTab(SESSION_OLD, 'Old Live', 'claude', 'working'),
      chatTab(SESSION_NEW, 'New Live', 'gemini', 'working')
    ]
    source.update(liveTabs, [], NOW)

    const rev1 = pub(
      [
        {
          identity: `orca_session_id:${SESSION_OLD}`,
          paneKey: chatPaneKey(SESSION_OLD),
          worktreeId: WT,
          sessionId: SESSION_OLD
        }
      ],
      { epoch: 'e1', revision: 1 }
    )
    const rev2 = pub(
      [
        {
          identity: `orca_session_id:${SESSION_NEW}`,
          paneKey: chatPaneKey(SESSION_NEW),
          worktreeId: WT,
          sessionId: SESSION_NEW
        }
      ],
      { epoch: 'e1', revision: 2 }
    )

    let listCalls = 0
    const pendingResolvers: ((response: RpcResponse) => void)[] = []
    const client: RpcClient = {
      sendRequest: async () => {
        listCalls += 1
        return await new Promise<RpcResponse>((resolve) => {
          pendingResolvers.push(resolve)
        })
      },
      subscribe: () => () => {},
      updateTerminalSubscriptionViewport: () => {},
      getState: () => 'connected',
      getReconnectAttempt: () => 0,
      getLastConnectedAt: () => NOW,
      getGeneration: () => 1,
      onStateChange: () => () => {},
      notifyForeground: () => {},
      close: () => {}
    }

    type Frame = {
      type?: 'snapshot' | 'updated'
      worktree: string
      tabs: MobileSessionTab[]
      agentSenderAssociations?: AgentSenderPublication
      agentSenderAssociationsOmitted?: AgentSenderPublication['revision']
    }

    let appRevision = 0
    const health = new MobileSessionTabsStreamHealth<Frame, MobileSessionTab>({
      client,
      scope: `id:${WT}`,
      apply: (frame, frameSource) => {
        store.applySessionTabsResult(HOST_A, frame, frameSource)
        appRevision += 1
        return { accepted: true, effectiveTabs: frame.tabs, applicationRevision: appRevision }
      },
      consumeAccepted: () => {},
      observeListResult: (frame) => {
        store.applySessionTabsResult(HOST_A, frame, 'list')
      },
      hasRecoveryNeed: () => store.needsSenderSync(HOST_A, WT),
      getApplicationRevision: () => appRevision
    })
    health.setReconciliationActive(true)
    const sub = health.beginSubscription()

    sub.listener({
      type: 'updated',
      worktree: WT,
      tabs: liveTabs,
      agentSenderAssociations: rev1
    })
    expect(health.isCertified()).toBe(true)
    expect(source.view(senderOld)).toEqual({ agentType: 'claude', dot: 'working' })

    // Stream omits rev 2 (> 640 KiB): retains rev 1 until list returns (no blank flicker) and does not fetch unthrottled.
    sub.listener({
      type: 'updated',
      worktree: WT,
      tabs: liveTabs,
      agentSenderAssociationsOmitted: rev2.revision
    })
    expect(source.view(senderOld)).toEqual({ agentType: 'claude', dot: 'working' })
    expect(store.needsSenderSync(HOST_A, WT)).toBe(true)
    expect(listCalls).toBe(0)

    // Scheduled 2 s poll starts one list fetch; a stale older reply (< rev 2) cannot win or clear sync.
    const pollPromise = health.poll()
    expect(pollPromise).not.toBeNull()
    expect(listCalls).toBe(1)
    expect(
      store.applySessionTabsResult(HOST_A, { worktree: WT, agentSenderAssociations: rev1 }, 'list')
    ).toBe(false)
    expect(store.needsSenderSync(HOST_A, WT)).toBe(true)

    // A racing stream tick advances applicationRevision while list is in flight; observeListResult still lands rev 2.
    sub.listener({ type: 'updated', worktree: WT, tabs: liveTabs })
    pendingResolvers.shift()?.({
      id: 'req-1',
      ok: true,
      result: { worktree: WT, tabs: liveTabs, agentSenderAssociations: rev2 }
    })
    await pollPromise
    expect(store.needsSenderSync(HOST_A, WT)).toBe(false)
    expect(source.view(senderOld)).toEqual({ agentType: 'claude' })
    expect(source.view(senderNew)).toEqual({ agentType: 'gemini', dot: 'working' })
    expect(health.poll()).toBeNull()

    // Delayed omission for an already-delivered revision is a no-op.
    expect(
      store.applySessionTabsResult(
        HOST_A,
        { worktree: WT, agentSenderAssociationsOmitted: rev2.revision },
        'stream'
      )
    ).toBe(false)
    expect(source.view(senderNew)).toEqual({ agentType: 'gemini', dot: 'working' })
    expect(store.needsSenderSync(HOST_A, WT)).toBe(false)

    sub.cancel()
    health.dispose()
  })

  it('clears stale senders and stops retrying when list also omits or fails repeatedly on a quiet stream', async () => {
    const store = createMobileAgentSenderStore()
    const source = createMobileAgentMessageSource(HOST_A, WT, store)
    const sender = senderOf(`orca_session_id:${SESSION_OLD}`, {
      name: 'Old Chat',
      agent: 'claude',
      orcaSessionId: SESSION_OLD
    })
    const liveTabs = [chatTab(SESSION_OLD, 'Old Live', 'claude', 'working')]
    source.update(liveTabs, [], NOW)

    const rev1 = pub(
      [
        {
          identity: `orca_session_id:${SESSION_OLD}`,
          paneKey: chatPaneKey(SESSION_OLD),
          worktreeId: WT,
          sessionId: SESSION_OLD
        }
      ],
      { epoch: 'e1', revision: 1 }
    )
    store.applySessionTabsResult(HOST_A, { worktree: WT, agentSenderAssociations: rev1 }, 'stream')
    expect(source.view(sender)).toEqual({ agentType: 'claude', dot: 'working' })

    // When list also omits rev 2 (> 8 MiB), stale rev 1 clears and repeated rev 2 stream markers do not re-arm sync.
    const rev2 = { epoch: 'e1', revision: 2 }
    store.applySessionTabsResult(
      HOST_A,
      { worktree: WT, agentSenderAssociationsOmitted: rev2 },
      'stream'
    )
    expect(store.needsSenderSync(HOST_A, WT)).toBe(true)
    expect(
      store.applySessionTabsResult(
        HOST_A,
        { worktree: WT, agentSenderAssociationsOmitted: rev2 },
        'list'
      )
    ).toBe(true)
    expect(source.view(sender)).toEqual({ agentType: 'claude' })
    expect(store.needsSenderSync(HOST_A, WT)).toBe(false)
    store.applySessionTabsResult(
      HOST_A,
      { worktree: WT, agentSenderAssociationsOmitted: rev2 },
      'stream'
    )
    expect(store.needsSenderSync(HOST_A, WT)).toBe(false)

    // When list fails repeatedly on a quiet live stream, stale rev 3 clears and poll() stops issuing requests.
    let failedListCalls = 0
    const failingClient: RpcClient = {
      sendRequest: async () => {
        failedListCalls += 1
        return {
          id: `req-fail-${failedListCalls}`,
          ok: false,
          error: { code: 'reply_too_large', message: 'staging pool full' }
        }
      },
      subscribe: () => () => {},
      updateTerminalSubscriptionViewport: () => {},
      getState: () => 'connected',
      getReconnectAttempt: () => 0,
      getLastConnectedAt: () => NOW,
      getGeneration: () => 1,
      onStateChange: () => () => {},
      notifyForeground: () => {},
      close: () => {}
    }
    type Frame = {
      type?: 'updated'
      worktree: string
      tabs: MobileSessionTab[]
      agentSenderAssociations?: AgentSenderPublication
      agentSenderAssociationsOmitted?: AgentSenderPublication['revision']
    }
    const health = new MobileSessionTabsStreamHealth<Frame, MobileSessionTab>({
      client: failingClient,
      scope: `id:${WT}`,
      apply: (frame, frameSource) => {
        store.applySessionTabsResult(HOST_A, frame, frameSource)
        return { accepted: true, effectiveTabs: frame.tabs }
      },
      consumeAccepted: () => {},
      hasRecoveryNeed: () => store.needsSenderSync(HOST_A, WT),
      onFetchFailed: () => {
        store.noteSenderSyncFailure(HOST_A, WT)
      }
    })
    health.setReconciliationActive(true)
    const sub = health.beginSubscription()

    const rev3 = pub([...rev1.associations], { epoch: 'e1', revision: 3 })
    sub.listener({
      type: 'updated',
      worktree: WT,
      tabs: liveTabs,
      agentSenderAssociations: rev3
    })
    expect(source.view(sender)).toEqual({ agentType: 'claude', dot: 'working' })

    sub.listener({
      type: 'updated',
      worktree: WT,
      tabs: liveTabs,
      agentSenderAssociationsOmitted: { epoch: 'e1', revision: 4 }
    })
    await health.poll()
    await health.poll()
    await health.poll()
    expect(failedListCalls).toBe(3)
    expect(store.needsSenderSync(HOST_A, WT)).toBe(false)
    expect(source.view(sender)).toEqual({ agentType: 'claude' })
    // Stream stays quiet: next poll stops rather than looping on an unsatisfied requirement.
    expect(health.poll()).toBeNull()
    expect(failedListCalls).toBe(3)

    // A newer rev 5 re-arms sync with a fresh retry budget.
    sub.listener({
      type: 'updated',
      worktree: WT,
      tabs: liveTabs,
      agentSenderAssociationsOmitted: { epoch: 'e1', revision: 5 }
    })
    expect(store.needsSenderSync(HOST_A, WT)).toBe(true)

    sub.cancel()
    health.dispose()
  })

  it('clears stale senders on markerless near-cap list replies without letting superseded or activate replies wipe fresh senders', () => {
    const store = createMobileAgentSenderStore()
    const source = createMobileAgentMessageSource(HOST_A, WT, store)
    const senderOld = senderOf(`orca_session_id:${SESSION_OLD}`, {
      name: 'Old Chat',
      agent: 'claude',
      orcaSessionId: SESSION_OLD
    })
    const senderNew = senderOf(`orca_session_id:${SESSION_NEW}`, {
      name: 'New Chat',
      agent: 'gemini',
      orcaSessionId: SESSION_NEW
    })
    const liveTabs = [
      chatTab(SESSION_OLD, 'Old Live', 'claude', 'working'),
      chatTab(SESSION_NEW, 'New Live', 'gemini', 'working')
    ]
    source.update(liveTabs, [], NOW)

    const rev1 = pub(
      [
        {
          identity: `orca_session_id:${SESSION_OLD}`,
          paneKey: chatPaneKey(SESSION_OLD),
          worktreeId: WT,
          sessionId: SESSION_OLD
        }
      ],
      { epoch: 'e1', revision: 1 }
    )
    const rev2 = pub(
      [
        {
          identity: `orca_session_id:${SESSION_NEW}`,
          paneKey: chatPaneKey(SESSION_NEW),
          worktreeId: WT,
          sessionId: SESSION_NEW
        }
      ],
      { epoch: 'e1', revision: 2 }
    )

    store.applySessionTabsResult(HOST_A, { worktree: WT, agentSenderAssociations: rev1 }, 'stream')
    expect(source.view(senderOld)).toEqual({ agentType: 'claude', dot: 'working' })

    // Activate reply (default non-list source) omits agentSenderAssociations and preserves stored senders + pending sync.
    store.applySessionTabsResult(
      HOST_A,
      { worktree: WT, agentSenderAssociationsOmitted: rev2.revision },
      'stream'
    )
    expect(store.needsSenderSync(HOST_A, WT)).toBe(true)
    expect(store.applySessionTabsResult(HOST_A, { worktree: WT })).toBe(false)
    expect(store.needsSenderSync(HOST_A, WT)).toBe(true)
    expect(source.view(senderOld)).toEqual({ agentType: 'claude', dot: 'working' })

    // Near-cap markerless list reply clears stale rev1 senders, marks rev2 unsatisfiable, and stops re-arming.
    expect(store.applySessionTabsResult(HOST_A, { worktree: WT }, 'list')).toBe(true)
    expect(store.needsSenderSync(HOST_A, WT)).toBe(false)
    expect(source.view(senderOld)).toEqual({ agentType: 'claude' })
    store.applySessionTabsResult(
      HOST_A,
      { worktree: WT, agentSenderAssociationsOmitted: rev2.revision },
      'stream'
    )
    expect(store.needsSenderSync(HOST_A, WT)).toBe(false)

    // Markerless list reply also clears stale senders when no sync was pending.
    store.applySessionTabsResult(HOST_A, { worktree: WT, agentSenderAssociations: rev2 }, 'stream')
    expect(source.view(senderNew)).toEqual({ agentType: 'gemini', dot: 'working' })
    expect(store.applySessionTabsResult(HOST_A, { worktree: WT }, 'list')).toBe(true)
    expect(source.view(senderNew)).toEqual({ agentType: 'gemini' })

    // A superseded markerless list reply must NOT wipe fresh senders delivered by a racing stream frame,
    // nor retire a newer pending omission started after the list fence, but DOES clear stale senders
    // once a fenced list started after that omission returns markerless.
    store.applySessionTabsResult(HOST_A, { worktree: WT, agentSenderAssociations: rev2 }, 'stream')
    const beforeRev3Fence = store.captureListFence()
    expect(
      store.applySessionTabsResult(HOST_A, { worktree: WT }, 'superseded-list', beforeRev3Fence)
    ).toBe(false)
    expect(source.view(senderNew)).toEqual({ agentType: 'gemini', dot: 'working' })

    store.applySessionTabsResult(
      HOST_A,
      { worktree: WT, agentSenderAssociationsOmitted: { epoch: 'e1', revision: 3 } },
      'stream'
    )
    expect(
      store.applySessionTabsResult(HOST_A, { worktree: WT }, 'superseded-list', beforeRev3Fence)
    ).toBe(false)
    expect(store.needsSenderSync(HOST_A, WT)).toBe(true)
    expect(source.view(senderNew)).toEqual({ agentType: 'gemini', dot: 'working' })

    const afterRev3Fence = store.captureListFence()
    expect(
      store.applySessionTabsResult(HOST_A, { worktree: WT }, 'superseded-list', afterRev3Fence)
    ).toBe(true)
    expect(store.needsSenderSync(HOST_A, WT)).toBe(false)
    expect(source.view(senderNew)).toEqual({ agentType: 'gemini' })
  })
})
