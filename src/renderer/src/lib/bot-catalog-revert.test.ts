import { describe, expect, it } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { applyBotUpdates } from '#shared/rpc-contract/bots-params'
import { mascotAvatar } from '#shared/bot-avatar'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { revertFailedBotUpdate } from './bot-catalog'
import { stampBotHost } from './bot-catalog-snapshot'

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'bot-1',
    name: 'Bot One',
    hostId: 'local',
    folder: 'bot-one',
    folderWorkspaceId: 'fw-1',
    agent: 'claude',
    avatar: mascotAvatar('K2'),
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    linearWorkspaces: [],
    github: null,
    google: false,
    chatSessionId: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

describe('revertFailedBotUpdate', () => {
  it('reverts a changed field when a single optimistic update fails', () => {
    const previous = makeBot({ slackMirror: true })
    const optimistic = applyBotUpdates(previous, { slackMirror: false })

    const reverted = revertFailedBotUpdate(optimistic, previous, optimistic)

    expect(reverted).not.toBeNull()
    expect(reverted?.slackMirror).toBe(true)
    expect(reverted?.hostId).toBe('local')
  })

  it('preserves concurrent updates on other fields while reverting only the failed update', () => {
    const previous = makeBot({ name: 'Old Name', slackMirror: true })
    const optimisticA = applyBotUpdates(previous, { slackMirror: false })
    const currentAfterB = applyBotUpdates(optimisticA, { name: 'New Name' })

    const reverted = revertFailedBotUpdate(currentAfterB, previous, optimisticA)

    expect(reverted).not.toBeNull()
    expect(reverted?.slackMirror).toBe(true)
    expect(reverted?.name).toBe('New Name')
  })

  it('keeps the later value and returns null when a concurrent update overwrote the same field', () => {
    const previous = makeBot({ name: 'A' })
    const optimisticA = applyBotUpdates(previous, { name: 'B' })
    const currentAfterB = applyBotUpdates(optimisticA, { name: 'C' })

    const reverted = revertFailedBotUpdate(currentAfterB, previous, optimisticA)

    expect(reverted).toBeNull()
    expect(currentAfterB.name).toBe('C')
  })

  it('deletes a key that did not exist on previous when adding it fails', () => {
    const previous = makeBot()
    expect(Object.hasOwn(previous, 'slackMirror')).toBe(false)
    const optimistic = applyBotUpdates(previous, { slackMirror: false })

    const reverted = revertFailedBotUpdate(optimistic, previous, optimistic)

    expect(reverted).not.toBeNull()
    expect(Object.hasOwn(reverted!, 'slackMirror')).toBe(false)
    expect(reverted?.slackMirror).toBeUndefined()
  })

  it('restores a key deleted by an optimistic update (e.g. projectId: null) and leaves hostId untouched', () => {
    const remoteHostId = toRuntimeExecutionHostId('srv-1')
    const previous = stampBotHost(remoteHostId, makeBot({ projectId: 'proj-1' }))
    const optimistic = applyBotUpdates(previous, { projectId: null })
    const stampedCurrent = stampBotHost(remoteHostId, optimistic)

    const reverted = revertFailedBotUpdate(stampedCurrent, previous, optimistic)

    expect(reverted).not.toBeNull()
    expect(reverted?.projectId).toBe('proj-1')
    expect(reverted?.hostId).toBe(remoteHostId)
  })
})
