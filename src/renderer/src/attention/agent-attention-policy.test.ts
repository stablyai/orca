import { expect, it } from 'vitest'
import type { AgentAttentionSurface } from './agent-attention-contract'
import { resolveAgentAttention, type AgentAttentionRequest } from './agent-attention-policy'

const surface: AgentAttentionSurface = {
  isWorkspaceMuted: () => false,
  isWorkspaceActive: () => true,
  isWorkspaceViewed: () => false,
  isSurfaceViewed: () => false,
  hasLiveSession: () => true,
  admitSurface: () => ({ admitted: true, groupId: 'tab' }),
  resolveViewedSubjectKey: () => null
}

const worker: AgentAttentionRequest = {
  subject: { workspaceId: 'folder:project', surfaceKey: 'worker' },
  reason: 'agent-completion',
  settlesTurn: true,
  hasFreshActivityEvidence: false,
  coordinatorOnlyNews: true,
  botSpawnedNews: true,
  activeWorkerCompletion: true
}

it('only the selected dispatched worker can bypass both mutes, without raising unread', () => {
  expect(resolveAgentAttention(worker, surface)).toEqual({
    admitted: true,
    unread: null,
    delivery: {
      workspaceId: 'folder:project',
      subjectKey: 'worker',
      workspaceIsActive: true,
      desktopOnly: true
    }
  })
  expect(resolveAgentAttention({ ...worker, activeWorkerCompletion: false }, surface)).toEqual({
    admitted: false,
    cause: 'coordinator-only-news'
  })
  expect(resolveAgentAttention({ ...worker, coordinatorOnlyNews: false }, surface)).toEqual({
    admitted: false,
    cause: 'bot-spawned-news'
  })
})

it('still rejects muted, dead and superseded worker surfaces', () => {
  expect(resolveAgentAttention(worker, { ...surface, isWorkspaceMuted: () => true })).toEqual({
    admitted: false,
    cause: 'muted-workspace'
  })
  expect(resolveAgentAttention(worker, { ...surface, hasLiveSession: () => false })).toEqual({
    admitted: false,
    cause: 'no-live-session'
  })
  expect(
    resolveAgentAttention(worker, {
      ...surface,
      admitSurface: () => ({ admitted: false, cause: 'superseded-surface' })
    })
  ).toEqual({ admitted: false, cause: 'superseded-surface' })
})
