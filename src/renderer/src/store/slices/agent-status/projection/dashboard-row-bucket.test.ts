import { expect, it } from 'vitest'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { isAgentSubjectUnread } from '@/attention/agent-attention-acknowledgement'
import { dashboardRowBucketProjection } from './dashboard-row-bucket'

const entry = (quiet?: true, lastAssistantMessage?: string): AgentStatusEntry => {
  const value: AgentStatusEntry = {
    paneKey: 'tab:leaf',
    state: 'done',
    prompt: 'prompt',
    updatedAt: 200,
    stateStartedAt: 200,
    stateHistory: [],
    quiet,
    ...(lastAssistantMessage ? { lastAssistantMessage } : {})
  }
  return value
}

it('keeps a first quiet turn idle and read while preserving prior visible reply acknowledgement', () => {
  const silent = entry(true)
  const silentRecords = {
    liveTurns: new Map([['tab:leaf', silent]]),
    acknowledgedTurnStartedAt: {}
  }
  const silentProjection = dashboardRowBucketProjection(
    { paneKey: 'tab:leaf', entry: silent, state: 'done', startedAt: 200 },
    silentRecords
  )

  expect(silentProjection.unseen).toBe(false)
  expect(silentProjection.bucket).toBe('idle')
  expect(isAgentSubjectUnread(silentRecords, 'tab:leaf')).toBe(false)

  const visible = { ...entry(true, 'Old visible reply'), stateStartedAt: 100 }
  const ackedRecords = {
    liveTurns: new Map([['tab:leaf', visible]]),
    acknowledgedTurnStartedAt: { 'tab:leaf': 100 }
  }
  const ackedProjection = dashboardRowBucketProjection(
    { paneKey: 'tab:leaf', entry: visible, state: 'done', startedAt: 100 },
    ackedRecords
  )

  expect(ackedProjection.unseen).toBe(false)
  expect(ackedProjection.bucket).toBe('idle')
  expect(isAgentSubjectUnread(ackedRecords, 'tab:leaf')).toBe(false)

  const unreadRecords = {
    liveTurns: new Map([['tab:leaf', visible]]),
    acknowledgedTurnStartedAt: { 'tab:leaf': 0 }
  }
  const unreadProjection = dashboardRowBucketProjection(
    { paneKey: 'tab:leaf', entry: visible, state: 'done', startedAt: 100 },
    unreadRecords
  )

  expect(unreadProjection.unseen).toBe(true)
  expect(unreadProjection.bucket).toBe('done')
  expect(isAgentSubjectUnread(unreadRecords, 'tab:leaf')).toBe(true)
})
