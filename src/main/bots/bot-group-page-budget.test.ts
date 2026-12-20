import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES } from '../../shared/remote-runtime/remote-runtime-memory-limits'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { readBotGroup } from './bot-group-delivery'
import { runtimeBotGroups } from './bot-group-runtime'

const PAGE_BUDGET = 1024 * 1024
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value))

let directory: string
let db: OrchestrationDb

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-group-page-budget-'))
  db = new OrchestrationDb(join(directory, 'orchestration.db'))
})

afterEach(() => {
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

function roomWithPosts(texts: readonly string[]) {
  const runtime = {
    getOrchestrationDb: () => db,
    bots: { assertEnabled: () => {}, list: () => [] },
    notifyBotGroupsChanged: () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the read uses only the stubbed store and bot ports.
  const groups = runtimeBotGroups(runtime as unknown as OrcaRuntimeService)
  groups.store.put({
    id: 'room-1',
    name: 'Release',
    hostId: 'local',
    revision: 1,
    folder: '/work/release',
    folderWorkspaceId: 'folder:release',
    createdAt: 0,
    members: [],
    replyMode: { kind: 'all' }
  })
  texts.forEach((text, index) =>
    groups.store.append({
      id: `post-${index + 1}`,
      groupId: 'room-1',
      author: { kind: 'owner' },
      text,
      createdAt: index,
      turns: []
    })
  )
  return groups
}

describe('bot group room page byte budget', () => {
  it('cuts a page of maximum-size posts to the budget and pages the rest with no gap or repeat', () => {
    const groups = roomWithPosts(Array.from({ length: 40 }, () => '字'.repeat(100_000)))
    expect(bytes(groups.store.roomMessages('room-1', undefined, 40))).toBeGreaterThan(
      REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES
    )

    const newest = readBotGroup(groups, 'room-1')
    expect(bytes(newest.messages)).toBeLessThanOrEqual(PAGE_BUDGET)
    expect(newest.messages.map((message) => message.id)).toEqual(['post-38', 'post-39', 'post-40'])
    expect(newest.hasEarlier).toBe(true)

    const read = [newest]
    while (read[0].hasEarlier) {
      read.unshift(readBotGroup(groups, 'room-1', read[0].messages[0].sequence))
      expect(bytes(read[0].messages)).toBeLessThanOrEqual(PAGE_BUDGET)
    }
    expect(read.flatMap((page) => page.messages.map((message) => message.id))).toEqual(
      Array.from({ length: 40 }, (_, index) => `post-${index + 1}`)
    )
  })

  it('always sends the newest post, even when it alone is over the budget', () => {
    const groups = roomWithPosts(['earlier', '字'.repeat(400_000)])

    const newest = readBotGroup(groups, 'room-1')
    expect(bytes(newest.messages)).toBeGreaterThan(PAGE_BUDGET)
    expect(newest.messages.map((message) => message.id)).toEqual(['post-2'])
    expect(newest.hasEarlier).toBe(true)

    const earlier = readBotGroup(groups, 'room-1', newest.messages[0].sequence)
    expect(earlier.messages.map((message) => message.id)).toEqual(['post-1'])
    expect(earlier.hasEarlier).toBe(false)
  })

  it('leaves a page under the budget at 40 posts', () => {
    const groups = roomWithPosts(Array.from({ length: 41 }, (_, index) => `post ${index + 1}`))

    const newest = readBotGroup(groups, 'room-1')
    expect(newest.messages).toHaveLength(40)
    expect(newest.messages[0].id).toBe('post-2')
    expect(newest.hasEarlier).toBe(true)
  })

  it('excludes display-only notices before applying the 40-message context limit while keeping UI pages intact', () => {
    const groups = roomWithPosts(['owner question before notices'])
    for (let index = 0; index < 80; index += 1) {
      groups.store.append({
        id: `notice-${index + 1}`,
        groupId: 'room-1',
        author: { kind: 'notice', label: 'Local automation', idempotencyKey: `k-${index + 1}` },
        text: `Notice ${index + 1}`,
        createdAt: index + 10,
        turns: []
      })
    }

    const contextPage = groups.store.roomMessages(
      'room-1',
      undefined,
      40,
      Number.MAX_SAFE_INTEGER,
      true
    )
    expect(contextPage.map((message) => message.id)).toEqual(['post-1'])

    const uiPage = groups.store.roomMessages('room-1', undefined, 40)
    expect(uiPage).toHaveLength(40)
    expect(uiPage.every((message) => message.author.kind === 'notice')).toBe(true)
  })
})
