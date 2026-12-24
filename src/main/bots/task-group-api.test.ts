import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotGroup, BotGroupMessage } from '../../shared/bots/bot-group'
import {
  TaskGroupArchiveManifest,
  TaskGroupCreate,
  taskGroupCanonicalJson
} from '../../shared/bots/task-group-api'
import { sha256Hex, taskGroupIdFor } from './task-group-api'

const { createBotGroupMock } = vi.hoisted(() => ({ createBotGroupMock: vi.fn() }))
vi.mock('./bot-group-membership', () => ({ createBotGroup: createBotGroupMock }))

import {
  TaskGroupApiError,
  createIdempotentTaskGroup,
  listTaskGroups,
  readTaskGroup,
  sendTaskGroupMessage,
  taskGroupRequestFingerprint
} from './task-group-api'
import { deleteArchivedTaskGroup, exportTaskGroupSnapshot } from './task-group-archive'

const SHA = 'c'.repeat(64)
const baseCreate = {
  schemaVersion: 1 as const,
  taskId: 'dev-20261218-001',
  template: { name: 'development', version: '1.0.0' },
  groupName: 'dev-20261218-001',
  botIds: ['bot-dev', 'bot-review'],
  defaultResponderBotId: 'bot-dev',
  taskCardSha256: SHA,
  approval: { approvedBy: 'owner', approvedAt: '2026-12-18T08:00:00.000Z' }
}

function groupRecord(input: { id: string; name: string; task?: BotGroup['task'] }): BotGroup {
  const members = [
    { botId: 'bot-dev', sessionId: 'bot-group-member-dev' },
    { botId: 'bot-review', sessionId: 'bot-group-member-review' }
  ]
  return {
    id: input.id,
    name: input.name,
    hostId: 'local',
    revision: 1,
    folder: 'bot-group-home',
    folderWorkspaceId: 'folder:bot-group-home',
    createdAt: 1000,
    members,
    replyMode: { kind: 'bot', botId: 'bot-dev' },
    ...(input.task ? { task: input.task } : {})
  } as BotGroup
}

class FakeBotGroups {
  readonly db = new DatabaseSync(':memory:')
  readonly runtime = { getOrchestrationDb: () => ({ db: this.db }) }
  readonly queues = new Map<string, Promise<void>>()
  readonly groups = new Map<string, BotGroup>()
  readonly messagesByGroup = new Map<string, BotGroupMessage[]>()
  readonly store = {
    listing: (): BotGroup[] => [...this.groups.values()],
    messages: (groupId: string): BotGroupMessage[] => this.messagesByGroup.get(groupId) ?? []
  }
  readonly deleted: string[] = []
  readonly named = (group: BotGroup): BotGroup => group
  readonly listing = (): BotGroup[] => [...this.groups.values()]
  readonly messages = (groupId: string): BotGroupMessage[] =>
    this.messagesByGroup.get(groupId) ?? []
  readonly delete = async (groupId: string): Promise<void> => {
    this.deleted.push(groupId)
    this.groups.delete(groupId)
  }
  readonly read = (params: { groupId: string; threadId?: string }) => ({
    group: this.groups.get(params.groupId)!,
    messages: this.messages(params.groupId),
    hasEarlier: false
  })
  readonly send = async (params: { groupId: string; text: string; messageId: string }) => {
    const message = {
      id: params.messageId,
      groupId: params.groupId,
      sequence: 1,
      author: { kind: 'owner' },
      text: params.text,
      createdAt: 1,
      turns: []
    } as BotGroupMessage
    this.messagesByGroup.set(params.groupId, [...this.messages(params.groupId), message])
    return message
  }
}

let fake: FakeBotGroups
let failNextCreate = false
let tempDirs: string[] = []

beforeEach(() => {
  fake = new FakeBotGroups()
  failNextCreate = false
  createBotGroupMock.mockReset()
  createBotGroupMock.mockImplementation(
    async (
      groups: FakeBotGroups,
      input: { name: string; botIds: string[]; id: string; task: BotGroup['task'] }
    ) => {
      if (failNextCreate) {
        failNextCreate = false
        throw new Error('simulated session start failure')
      }
      const group = groupRecord({ id: input.id, name: input.name, task: input.task })
      groups.groups.set(group.id, group)
      return group
    }
  )
})

afterEach(async () => {
  for (const dir of tempDirs) {
    await rm(dir, { recursive: true, force: true })
  }
  tempDirs = []
  fake.db.close()
})

function parsed(overrides: Record<string, unknown> = {}) {
  return TaskGroupCreate.parse({ ...baseCreate, ...overrides })
}

async function writeArchive(groupId: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-task-group-archive-'))
  tempDirs.push(dir)
  const payload = exportTaskGroupSnapshot(fake as never, { groupId })
  const canonical = taskGroupCanonicalJson(payload.snapshot)
  expect(sha256Hex(canonical)).toBe(payload.snapshotSha256)
  const manifest = TaskGroupArchiveManifest.parse({
    schemaVersion: 1,
    kind: 'orca-task-group-archive',
    groupId: payload.groupId,
    taskId: payload.taskId,
    exportedAt: payload.exportedAt,
    snapshot: {
      file: 'snapshot.json',
      bytes: Buffer.byteLength(canonical),
      sha256: payload.snapshotSha256
    }
  })
  await writeFile(join(dir, 'snapshot.json'), canonical)
  const manifestPath = join(dir, 'manifest.json')
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2))
  return manifestPath
}

describe('task group launch', () => {
  it('creates once and returns the same group for an identical retry', async () => {
    const first = await createIdempotentTaskGroup(fake as never, parsed())
    const second = await createIdempotentTaskGroup(fake as never, parsed())
    expect(first.created).toBe(true)
    expect(second.created).toBe(false)
    expect(second.group.id).toBe(first.group.id)
    expect(first.group.id).toBe(taskGroupIdFor(baseCreate.taskId))
    expect(first.group.replyMode).toEqual({ kind: 'bot', botId: 'bot-dev' })
    expect(first.group.task?.requestFingerprint).toBe(taskGroupRequestFingerprint(parsed()))
    expect(createBotGroupMock).toHaveBeenCalledTimes(1)
  })

  it('serializes concurrent identical launches and still creates one group', async () => {
    const [a, b, c] = await Promise.all([
      createIdempotentTaskGroup(fake as never, parsed()),
      createIdempotentTaskGroup(fake as never, parsed()),
      createIdempotentTaskGroup(fake as never, parsed())
    ])
    expect([a.created, b.created, c.created].filter(Boolean)).toHaveLength(1)
    expect(new Set([a.group.id, b.group.id, c.group.id]).size).toBe(1)
    expect(createBotGroupMock).toHaveBeenCalledTimes(1)
  })

  it('refuses a changed launch request under the same task id', async () => {
    await createIdempotentTaskGroup(fake as never, parsed())
    await expect(
      createIdempotentTaskGroup(fake as never, parsed({ groupName: 'changed-name' }))
    ).rejects.toThrow(/different launch request/)
    expect(createBotGroupMock).toHaveBeenCalledTimes(1)
  })

  it('cleans up a failed create reservation so a corrected retry can launch', async () => {
    failNextCreate = true
    await expect(createIdempotentTaskGroup(fake as never, parsed())).rejects.toThrow(
      'simulated session start failure'
    )
    const retry = await createIdempotentTaskGroup(fake as never, parsed())
    expect(retry.created).toBe(true)
    expect(createBotGroupMock).toHaveBeenCalledTimes(2)
  })
})

describe('task group visibility', () => {
  it('lists only task-owned groups and refuses read/send on an owner room', async () => {
    await createIdempotentTaskGroup(fake as never, parsed())
    fake.groups.set('owner-room', groupRecord({ id: 'owner-room', name: 'Owner room' }))
    expect(listTaskGroups(fake as never).map((group) => group.name)).toEqual([baseCreate.groupName])
    expect(() => readTaskGroup(fake as never, { groupId: 'owner-room' })).toThrow(TaskGroupApiError)
    await expect(
      sendTaskGroupMessage(fake as never, {
        groupId: 'owner-room',
        revision: 1,
        messageId: '11111111-1111-4111-8111-111111111111',
        text: 'not allowed'
      })
    ).rejects.toThrow(/not owned by a task launch/)
  })

  it('reads and sends through a task-owned group', async () => {
    const made = await createIdempotentTaskGroup(fake as never, parsed())
    expect(readTaskGroup(fake as never, { groupId: made.group.id }).group.id).toBe(made.group.id)
    const message = await sendTaskGroupMessage(fake as never, {
      groupId: made.group.id,
      revision: 1,
      messageId: '11111111-1111-4111-8111-111111111111',
      text: 'task card'
    })
    expect(message.text).toBe('task card')
    expect(
      exportTaskGroupSnapshot(fake as never, { groupId: made.group.id }).snapshot.messages
    ).toHaveLength(1)
  })
})

describe('archive-verified deletion', () => {
  it('deletes after verifying a current archive, keeps a tombstone, and is idempotent', async () => {
    const made = await createIdempotentTaskGroup(fake as never, parsed())
    const manifestPath = await writeArchive(made.group.id)
    const deleted = await deleteArchivedTaskGroup(fake as never, {
      groupId: made.group.id,
      archiveManifestPath: manifestPath
    })
    expect(deleted.deleted).toBe(true)
    expect(fake.deleted).toEqual([made.group.id])
    expect(fake.groups.size).toBe(0)
    const again = await deleteArchivedTaskGroup(fake as never, {
      groupId: made.group.id,
      archiveManifestPath: manifestPath
    })
    expect(again.alreadyDeleted).toBe(true)
    await expect(createIdempotentTaskGroup(fake as never, parsed())).rejects.toThrow(/archived/)
  })

  it('blocks deletion when a post arrived after the snapshot was exported', async () => {
    const made = await createIdempotentTaskGroup(fake as never, parsed())
    const manifestPath = await writeArchive(made.group.id)
    fake.messagesByGroup.set(made.group.id, [
      {
        id: 'late',
        groupId: made.group.id,
        sequence: 1,
        author: { kind: 'owner' },
        text: 'late post',
        createdAt: 2,
        turns: []
      } as BotGroupMessage
    ])
    await expect(
      deleteArchivedTaskGroup(fake as never, {
        groupId: made.group.id,
        archiveManifestPath: manifestPath
      })
    ).rejects.toThrow(/Archive is stale/)
    expect(fake.deleted).toEqual([])
  })

  it('blocks deletion when the archived snapshot was tampered with', async () => {
    const made = await createIdempotentTaskGroup(fake as never, parsed())
    const manifestPath = await writeArchive(made.group.id)
    const snapshotPath = join(manifestPath, '..', 'snapshot.json')
    await writeFile(snapshotPath, `${await readFile(snapshotPath, 'utf8')} `)
    await expect(
      deleteArchivedTaskGroup(fake as never, {
        groupId: made.group.id,
        archiveManifestPath: manifestPath
      })
    ).rejects.toThrow(/does not match its manifest/)
    expect(fake.deleted).toEqual([])
  })

  it('blocks deletion when the manifest names another group', async () => {
    const made = await createIdempotentTaskGroup(fake as never, parsed())
    const manifestPath = await writeArchive(made.group.id)
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    manifest.groupId = 'another-group'
    await writeFile(manifestPath, JSON.stringify(manifest))
    await expect(
      deleteArchivedTaskGroup(fake as never, {
        groupId: made.group.id,
        archiveManifestPath: manifestPath
      })
    ).rejects.toThrow(/different groupId/)
    expect(fake.deleted).toEqual([])
  })
})
