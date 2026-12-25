import { useAppStore } from '@/store'
import {
  ENV,
  WT,
  makeSnapshot
} from '@/runtime/web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'
import type { BotGroup } from '../../../../../shared/bots/bot-group'

export const CHAT = 'chat-without-tab'
export const PAIRED = { kind: 'environment', environmentId: ENV } as const
export const GROUP_MEMBER = 'bot-group-member-researcher'
export const room: BotGroup = {
  id: 'research-room',
  name: 'Research',
  hostId: 'local',
  revision: 1,
  createdAt: 1,
  folder: 'research-room',
  folderWorkspaceId: 'research-home',
  replyMode: { kind: 'mentions' },
  members: [{ botId: 'researcher', sessionId: GROUP_MEMBER }]
}

export function selectWorkspace(worktreeId: string) {
  useAppStore.setState({
    activeWorktreeId: worktreeId,
    activeWorkspaceKey: null,
    activeView: 'terminal'
  })
}

export function located(sessionId: string, worktreeId = WT) {
  return { location: { kind: 'chat', sessionId, worktreeId } }
}

export function listedChat(sessionId: string) {
  return makeSnapshot(
    [
      {
        type: 'agent-session',
        id: `agent-session:${sessionId}`,
        sessionId,
        title: 'Restored chat',
        agent: 'codex',
        isActive: true
      }
    ],
    { snapshotVersion: 2 }
  )
}
export function deferredFixtureReveal() {
  const started = Promise.withResolvers<void>()
  const reveal = Promise.withResolvers<unknown>()
  let calls = 0
  return {
    started: started.promise,
    resolve: reveal.resolve,
    calls: () => calls,
    respond: async (method: string) => {
      if (method === 'orchestration.partyLocation') {
        return located(CHAT)
      }
      if (method === 'agentSession.reveal') {
        calls++
        started.resolve()
        return reveal.promise
      }
      return makeSnapshot([])
    }
  }
}
