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
const WT = 'repo::/wt'
const NOW = 10_000

const SESSION_OLD = createOrcaSessionId(() => '11111111-1111-4111-8111-111111111111')
const SESSION_NEW = createOrcaSessionId(() => '22222222-2222-4222-8222-222222222222')

type StreamFrame = {
  type?: 'snapshot' | 'updated'
  worktree: string
  tabs: MobileSessionTab[]
  agentSenderAssociations?: AgentSenderPublication
  agentSenderAssociationsOmitted?: AgentSenderPublication['revision']
}

function pub(
  associations: AgentSenderAssociation[],
  revision: { epoch: string; revision: number }
): AgentSenderPublication {
  return { associations, principals: [], attachments: [], revision }
}

function chatTab(id: OrcaSessionId, title: string, agent: 'claude' | 'gemini'): MobileSessionTab {
  return {
    type: 'agent-session',
    id: `chat-${id}`,
    title,
    sessionId: id,
    agent,
    isActive: false,
    chatStatus: {
      state: 'working',
      updatedAt: NOW - 100
    }
  }
}

function senderOf(
  address: string,
  agent: 'claude' | 'gemini',
  orcaSessionId: OrcaSessionId
): AgentMessageSender {
  return {
    party: {
      address,
      orcaSessionId,
      terminalHandle: null
    },
    name: 'Chat',
    agent
  }
}

describe('mobile agent sender request-start list fence', () => {
  it('fences markerless list replies to request start across superseded, advancing-omission, and tab-gate races', async () => {
    const store = createMobileAgentSenderStore()
    const source = createMobileAgentMessageSource(HOST_A, WT, store)
    const senderOld = senderOf(`orca_session_id:${SESSION_OLD}`, 'claude', SESSION_OLD)
    const senderNew = senderOf(`orca_session_id:${SESSION_NEW}`, 'gemini', SESSION_NEW)
    const liveTabs = [
      chatTab(SESSION_OLD, 'Old Live', 'claude'),
      chatTab(SESSION_NEW, 'New Live', 'gemini')
    ]
    source.update(liveTabs, [], NOW)

    const oldAssoc: AgentSenderAssociation = {
      identity: `orca_session_id:${SESSION_OLD}`,
      paneKey: chatPaneKey(SESSION_OLD),
      worktreeId: WT,
      sessionId: SESSION_OLD
    }
    const newAssoc: AgentSenderAssociation = {
      identity: `orca_session_id:${SESSION_NEW}`,
      paneKey: chatPaneKey(SESSION_NEW),
      worktreeId: WT,
      sessionId: SESSION_NEW
    }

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

    let appRevision = 0
    let rejectNextApply = false
    const health = new MobileSessionTabsStreamHealth<StreamFrame, MobileSessionTab>({
      client,
      scope: `id:${WT}`,
      apply: (frame, frameSource, listFence) => {
        if (rejectNextApply) {
          rejectNextApply = false
          store.applySessionTabsResult(
            HOST_A,
            frame,
            frameSource === 'list' ? 'superseded-list' : frameSource,
            listFence
          )
          return { accepted: false }
        }
        store.applySessionTabsResult(HOST_A, frame, frameSource, listFence)
        appRevision += 1
        return { accepted: true, effectiveTabs: frame.tabs, applicationRevision: appRevision }
      },
      consumeAccepted: () => {},
      observeListResult: (frame, listFence) => {
        store.applySessionTabsResult(HOST_A, frame, 'superseded-list', listFence)
      },
      captureListFence: () => store.captureListFence(),
      hasRecoveryNeed: () => store.needsSenderSync(HOST_A, WT),
      getApplicationRevision: () => appRevision
    })
    health.setReconciliationActive(true)
    const sub = health.beginSubscription()

    // Rev 1 lands on stream, then list #1 starts before rev 2/3 occur.
    sub.listener({
      type: 'updated',
      worktree: WT,
      tabs: liveTabs,
      agentSenderAssociations: pub([oldAssoc], { epoch: 'e1', revision: 1 })
    })
    const staleListPromise = health.requestReconciliation()
    expect(listCalls).toBe(1)

    // While list #1 is in flight, stream delivers valid rev 2 and then omits rev 3.
    sub.listener({
      type: 'updated',
      worktree: WT,
      tabs: liveTabs,
      agentSenderAssociations: pub([newAssoc], { epoch: 'e1', revision: 2 })
    })
    sub.listener({
      type: 'updated',
      worktree: WT,
      tabs: liveTabs,
      agentSenderAssociationsOmitted: { epoch: 'e1', revision: 3 }
    })

    // Stale markerless list #1 arrives as superseded-list: must keep rev 2 senders and rev 3 pending.
    pendingResolvers.shift()?.({
      id: 'req-1',
      ok: true,
      result: { worktree: WT, tabs: liveTabs }
    })
    await staleListPromise
    expect(store.needsSenderSync(HOST_A, WT)).toBe(true)
    expect(source.view(senderNew)).toEqual({ agentType: 'gemini', dot: 'working' })

    // Next poll starts list #2 fenced at rev 3; even with an unrelated stream tick in flight,
    // list #2 retires rev 3 as unsatisfiable, clears stale rev 2 senders, and stops polling.
    const rev3PollPromise = health.poll()
    expect(rev3PollPromise).not.toBeNull()
    expect(listCalls).toBe(2)
    sub.listener({ type: 'updated', worktree: WT, tabs: liveTabs })
    pendingResolvers.shift()?.({
      id: 'req-2',
      ok: true,
      result: { worktree: WT, tabs: liveTabs }
    })
    await rev3PollPromise
    expect(store.needsSenderSync(HOST_A, WT)).toBe(false)
    expect(source.view(senderNew)).toEqual({ agentType: 'gemini' })
    expect(health.poll()).toBeNull()

    // Request started while rev 5 is pending cannot retire newer rev 6 omitted while in flight.
    sub.listener({
      type: 'updated',
      worktree: WT,
      tabs: liveTabs,
      agentSenderAssociations: pub([newAssoc], { epoch: 'e1', revision: 4 })
    })
    sub.listener({
      type: 'updated',
      worktree: WT,
      tabs: liveTabs,
      agentSenderAssociationsOmitted: { epoch: 'e1', revision: 5 }
    })
    const rev5PollPromise = health.poll()
    expect(rev5PollPromise).not.toBeNull()
    expect(listCalls).toBe(3)
    sub.listener({
      type: 'updated',
      worktree: WT,
      tabs: liveTabs,
      agentSenderAssociationsOmitted: { epoch: 'e1', revision: 6 }
    })
    pendingResolvers.shift()?.({
      id: 'req-3',
      ok: true,
      result: { worktree: WT, tabs: liveTabs }
    })
    await rev5PollPromise
    expect(store.needsSenderSync(HOST_A, WT)).toBe(true)
    expect(source.view(senderNew)).toEqual({ agentType: 'gemini', dot: 'working' })

    // Non-superseded markerless list reply cannot wipe a newer publication from a tab-gate-rejected stream frame.
    sub.listener({
      type: 'updated',
      worktree: WT,
      tabs: liveTabs,
      agentSenderAssociations: pub([newAssoc], { epoch: 'e1', revision: 6 })
    })
    const nonSupersededListPromise = health.requestReconciliation()
    expect(listCalls).toBe(4)
    rejectNextApply = true
    sub.listener({
      type: 'updated',
      worktree: WT,
      tabs: liveTabs,
      agentSenderAssociations: pub([oldAssoc], { epoch: 'e1', revision: 7 })
    })
    pendingResolvers.shift()?.({
      id: 'req-4',
      ok: true,
      result: { worktree: WT, tabs: liveTabs }
    })
    await nonSupersededListPromise
    expect(source.view(senderOld)).toEqual({ agentType: 'claude', dot: 'working' })

    // Tab-gate-rejected markerless list reply also obeys the request fence against newer omissions.
    const gateRejectedListPromise = health.requestReconciliation()
    expect(listCalls).toBe(5)
    rejectNextApply = true
    sub.listener({
      type: 'updated',
      worktree: WT,
      tabs: liveTabs,
      agentSenderAssociationsOmitted: { epoch: 'e1', revision: 8 }
    })
    rejectNextApply = true
    pendingResolvers.shift()?.({
      id: 'req-5',
      ok: true,
      result: { worktree: WT, tabs: liveTabs }
    })
    await gateRejectedListPromise
    expect(store.needsSenderSync(HOST_A, WT)).toBe(true)
    expect(source.view(senderOld)).toEqual({ agentType: 'claude', dot: 'working' })

    // Host epoch change while a list request is in flight cannot be retired by the old-epoch reply.
    const epochFencePromise = health.poll()
    expect(epochFencePromise).not.toBeNull()
    expect(listCalls).toBe(6)
    sub.listener({
      type: 'updated',
      worktree: WT,
      tabs: liveTabs,
      agentSenderAssociations: pub([newAssoc], { epoch: 'e2', revision: 1 })
    })
    sub.listener({
      type: 'updated',
      worktree: WT,
      tabs: liveTabs,
      agentSenderAssociationsOmitted: { epoch: 'e2', revision: 2 }
    })
    pendingResolvers.shift()?.({
      id: 'req-6',
      ok: true,
      result: { worktree: WT, tabs: liveTabs }
    })
    await epochFencePromise
    expect(store.needsSenderSync(HOST_A, WT)).toBe(true)
    expect(source.view(senderNew)).toEqual({ agentType: 'gemini', dot: 'working' })

    sub.cancel()
    health.dispose()
  })
})
