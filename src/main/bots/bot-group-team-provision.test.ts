import { describe, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { BotGroup } from '../../shared/bots/bot-group'
import type { BotGroupTeamCreateParams } from '../../shared/bots/bot-group-team-schema'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import SyncDatabase from '../sqlite/sync-database'
import {
  createBotGroupTeam,
  retryBotGroupTeam,
  type BotGroupTeamProvisionDeps
} from './bot-group-team-provision'
import { deleteBotGroupTeam } from './bot-group-team-delete'
import { BotGroupTeamStore } from './bot-group-team-store'

function groupWithMembers(id: string, name: string, botIds: readonly string[]): BotGroup {
  return {
    id,
    name,
    hostId: 'local',
    revision: 1,
    folder: `/bots/group-${id}`,
    folderWorkspaceId: `folder:${id}`,
    createdAt: 0,
    members: botIds.map((botId) => ({ botId, sessionId: `session-${botId}` })),
    replyMode: { kind: 'all' }
  }
}

function harness() {
  const store = new BotGroupTeamStore(new SyncDatabase(':memory:'))
  const groups = new Map<string, BotGroup>()
  const createdBots: string[] = []
  const deletedGroups: string[] = []
  const failures = new Set<string>()
  let botSequence = 0
  let groupSequence = 0
  let roomSequence = 0
  let now = 1
  let notifications = 0
  const queues = new Map<string, Promise<void>>()

  const deps: BotGroupTeamProvisionDeps = {
    store,
    serializeTeam: (teamId, operation) => runKeyedSerializedOperation(queues, teamId, operation),
    createBot: async ({ member, name }) => {
      if (failures.delete(`bot:${member.key}`)) {
        throw new Error(`Could not create ${name}.`)
      }
      botSequence += 1
      createdBots.push(member.key)
      return { id: `bot-${botSequence}`, name } satisfies Pick<Bot, 'id' | 'name'>
    },
    createGroup: async ({ name, botIds }) => {
      if (failures.delete('group')) {
        throw new Error('Could not create the group.')
      }
      groupSequence += 1
      const group = groupWithMembers(`group-${groupSequence}`, name, botIds)
      groups.set(group.id, group)
      return group
    },
    updateGroup: async ({ groupId, botIds }) => {
      const group = groups.get(groupId)
      if (!group) {
        throw new Error('Missing group.')
      }
      groups.set(groupId, {
        ...groupWithMembers(group.id, group.name, botIds),
        threads: group.threads,
        revision: group.revision + 1
      })
    },
    readGroup: (groupId) => groups.get(groupId) ?? null,
    groupMemberIds: (groupId) => groups.get(groupId)?.members.map((member) => member.botId) ?? null,
    groupThreadIds: (groupId) => groups.get(groupId)?.threads?.map((thread) => thread.id) ?? null,
    createRoom: async (groupId) => {
      if (failures.delete('room')) {
        throw new Error('Could not create the room.')
      }
      const group = groups.get(groupId)
      if (!group) {
        throw new Error('Missing group.')
      }
      roomSequence += 1
      const threadId = `thread-${roomSequence}`
      groups.set(groupId, {
        ...group,
        threads: [
          ...(group.threads ?? []),
          {
            id: threadId,
            createdAt: roomSequence,
            members: group.members,
            title: undefined
          }
        ]
      })
      return { threadId }
    },
    renameRoom: async () => undefined,
    deleteGroup: async (groupId) => {
      deletedGroups.push(groupId)
      groups.delete(groupId)
    },
    notify: () => {
      notifications += 1
    },
    now: () => now++,
    newId: () => `team-${now}`
  }

  return {
    deps,
    store,
    groups,
    createdBots,
    deletedGroups,
    failures,
    notifications: () => notifications,
    botSequence: () => botSequence,
    groupSequence: () => groupSequence,
    roomSequence: () => roomSequence
  }
}

function params(overrides: Partial<BotGroupTeamCreateParams> = {}): BotGroupTeamCreateParams {
  return {
    templateId: 'product',
    templateVersion: 1,
    name: 'Launch team',
    clientRequestId: 'request-1',
    ...overrides
  }
}

describe('creating a team', () => {
  it('returns the same team for a repeated request id without creating anything twice', async () => {
    const test = harness()
    const [first, second] = await Promise.all([
      createBotGroupTeam(test.deps, params()),
      createBotGroupTeam(test.deps, params())
    ])

    expect(first.team.status).toBe('ready')
    expect(second.team.id).toBe(first.team.id)
    expect(test.botSequence()).toBe(4)
    expect(test.groupSequence()).toBe(1)
    expect(test.roomSequence()).toBe(2)
    expect(first.group?.threads).toHaveLength(2)
    expect(
      first.group?.threads?.every(
        (thread) =>
          thread.members.map((member) => member.botId).join() ===
          first.group?.members.map((member) => member.botId).join()
      )
    ).toBe(true)
  })

  it('stops before the group when a required bot fails, then retries only the missing steps', async () => {
    const test = harness()
    test.failures.add('bot:reviewer')
    const failed = await createBotGroupTeam(test.deps, params())

    expect(failed.team.status).toBe('failed')
    expect(failed.team.lastError).toMatchObject({ step: 'bot', key: 'reviewer' })
    expect(failed.team.mainGroupId).toBeUndefined()
    expect(test.createdBots).toEqual(['spec-lead'])
    expect(test.groupSequence()).toBe(0)

    const retried = await retryBotGroupTeam(test.deps, failed.team.id)

    expect(retried.team.status).toBe('ready')
    expect(test.createdBots).toEqual(['spec-lead', 'reviewer', 'investigator', 'release'])
    expect(test.groupSequence()).toBe(1)
    expect(retried.group?.members.map((member) => member.botId)).toEqual([
      'bot-1',
      'bot-2',
      'bot-3',
      'bot-4'
    ])
  })

  it('continues after an optional bot fails and adds it on retry without replacing the group', async () => {
    const test = harness()
    test.failures.add('bot:release')
    const partial = await createBotGroupTeam(test.deps, params())

    expect(partial.team.status).toBe('partial')
    expect(partial.team.members.find((member) => member.key === 'release')?.status).toBe('failed')
    expect(partial.group?.members).toHaveLength(3)

    const retried = await retryBotGroupTeam(test.deps, partial.team.id)

    expect(retried.team.status).toBe('ready')
    expect(retried.group?.id).toBe(partial.group?.id)
    expect(retried.group?.members.map((member) => member.botId)).toEqual([
      'bot-1',
      'bot-2',
      'bot-3',
      'bot-4'
    ])
    expect(test.groupSequence()).toBe(1)
    expect(test.roomSequence()).toBe(2)
  })

  it('retries a room failure without creating another group or room', async () => {
    const test = harness()
    test.failures.add('room')
    const partial = await createBotGroupTeam(test.deps, params())

    expect(partial.team.status).toBe('partial')
    expect(partial.team.lastError?.step).toBe('room')
    expect(test.groupSequence()).toBe(1)

    const retried = await retryBotGroupTeam(test.deps, partial.team.id)

    expect(retried.team.status).toBe('ready')
    expect(test.groupSequence()).toBe(1)
    expect(test.roomSequence()).toBe(2)
  })

  it('retries a failed group creation and keeps every created bot', async () => {
    const test = harness()
    test.failures.add('group')
    const partial = await createBotGroupTeam(test.deps, params())

    expect(partial.team.status).toBe('partial')
    expect(partial.team.mainGroupId).toBeUndefined()
    expect(test.createdBots).toHaveLength(4)

    const retried = await retryBotGroupTeam(test.deps, partial.team.id)

    expect(retried.team.status).toBe('ready')
    expect(test.createdBots).toHaveLength(4)
    expect(test.groupSequence()).toBe(1)
  })
})

describe('deleting a team', () => {
  it('removes its groups and record but keeps its bots', async () => {
    const test = harness()
    const created = await createBotGroupTeam(test.deps, params())

    await deleteBotGroupTeam(test.deps, created.team.id)

    expect(test.store.list()).toEqual([])
    expect(test.deletedGroups).toEqual([created.team.mainGroupId])
    expect(test.createdBots).toHaveLength(4)
  })
})
