import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'
import { setMainHttpClient } from '../network/http-client'
import { connect } from './client'
import { createFakeNotionApi, FAKE_NOTION_TOKEN } from './fake-notion-api.test-fixture'
import { setNotionTaskMapping } from './task-mapping-store'
import { getTask, listTasks } from './tasks'

// Every block claims children, so only the request budget can end the walk.
const endlessNotion = (pathname: string): unknown => {
  if (pathname.startsWith('/v1/pages/')) {
    return { id: 'page-1', properties: {} }
  }
  return pathname.startsWith('/v1/blocks/')
    ? { results: [{ id: 'block-1', type: 'toggle', has_children: true, toggle: {} }] }
    : undefined
}

const flip = (bytes: Buffer): Buffer => Buffer.from(bytes.map((byte) => byte ^ 0x5a))

describe('Notion task detail', () => {
  let home: string
  let api: ReturnType<typeof createFakeNotionApi>

  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), 'orca-notion-tasks-'))
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    // Stands in for safeStorage so no test reaches the OS keychain.
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: (plain) => flip(Buffer.from(plain)),
      decryptString: (cipher) => flip(cipher).toString(),
      describeProtectionGap: () => null
    })
    api = createFakeNotionApi({ route: endlessNotion })
    setMainHttpClient(api.client)
    await connect({ token: FAKE_NOTION_TOKEN })
    await setNotionTaskMapping({
      repoId: null,
      mapping: {
        dataSourceId: 'source-1',
        dataSourceName: 'Tasks',
        statusPropertyId: null,
        assigneePropertyId: null,
        priorityPropertyId: null,
        statusBuckets: {}
      }
    })
    api.requests.length = 0
  })

  afterEach(() => {
    setMainHttpClient(null)
    _resetSecretStoreForTests()
    vi.unstubAllEnvs()
    rmSync(home, { recursive: true, force: true })
  })

  it('refuses a page id that would reach another endpoint', async () => {
    const result = await getTask({ pageId: '../users/me', repoId: null })

    expect(result.ok).toBe(false)
    expect(api.requests).toEqual([])
  })

  it('bounds the block requests one page can spend', async () => {
    const result = await getTask({ pageId: 'page-1', repoId: null })

    expect(result).toMatchObject({ ok: true, truncated: true })
    // One page read plus at most MAX_BLOCK_DEPTH + 1 nested block reads.
    expect(api.requests).toHaveLength(10)
  })

  it('names the people a task is assigned to through a relation, and marks it as theirs', async () => {
    api = createFakeNotionApi({
      route: (pathname) => {
        const task = (id: string, person: string) => ({
          id,
          properties: { Assignee: { id: 'rel', type: 'relation', relation: [{ id: person }] } }
        })
        if (pathname.endsWith('/query')) {
          return { results: [task('task-1', 'person-1'), task('task-2', 'person-2')] }
        }
        return pathname === '/v1/pages/person-1'
          ? {
              id: 'person-1',
              properties: { Name: { type: 'title', title: [{ plain_text: 'Ada' }] } }
            }
          : undefined
      }
    })
    setMainHttpClient(api.client)
    await setNotionTaskMapping({
      repoId: null,
      mapping: {
        dataSourceId: 'source-1',
        dataSourceName: 'Tasks',
        statusPropertyId: null,
        assigneePropertyId: null,
        priorityPropertyId: null,
        assigneeRelation: { property: 'Assignee', pageIds: ['person-1', 'person-2'] },
        statusBuckets: {}
      }
    })
    const listed = await listTasks({ repoId: null })
    // The second person's page is not shared with the integration.
    expect(listed.ok && listed.tasks.map(({ assignees, mine }) => ({ assignees, mine }))).toEqual([
      { assignees: ['Ada'], mine: true },
      { assignees: [], mine: true }
    ])
  })
})

describe('notionTaskFilter', () => {
  const base = {
    dataSourceId: '2efbd3bd-193b-80c5-8fed-000b400e4cd8',
    dataSourceName: 'Engineering Tasks',
    statusPropertyId: null,
    assigneePropertyId: 'ONTd',
    priorityPropertyId: null,
    statusBuckets: {}
  }
  const omar = '176d872b-594c-8182-b23b-0002b022c95d'
  it('adds no filter without query or assignees', async () => {
    const { notionTaskFilter } = await import('./tasks')
    expect(notionTaskFilter(base, undefined)).toEqual({})
  })
  it('filters by assignee and combines with the title query', async () => {
    const { notionTaskFilter } = await import('./tasks')
    const source = { ...base, assigneeUserIds: [omar] }
    expect(notionTaskFilter(source, undefined)).toEqual({
      filter: { property: 'ONTd', people: { contains: omar } }
    })
    expect(notionTaskFilter(source, 'pay')).toEqual({
      filter: {
        and: [
          { property: 'title', title: { contains: 'pay' } },
          { property: 'ONTd', people: { contains: omar } }
        ]
      }
    })
  })
  it('also matches tasks assigned through a relation', async () => {
    const { notionTaskFilter } = await import('./tasks')
    const source = {
      ...base,
      assigneeUserIds: [omar],
      assigneeRelation: { property: 'Assignee', pageIds: ['person-page'] }
    }
    expect(notionTaskFilter(source, 'pay')).toEqual({
      filter: {
        and: [
          { property: 'title', title: { contains: 'pay' } },
          {
            or: [
              { property: 'ONTd', people: { contains: omar } },
              { property: 'Assignee', relation: { contains: 'person-page' } }
            ]
          }
        ]
      }
    })
  })
  it('keeps a valid relation assignee when a mapping is read back', async () => {
    const { normalizeNotionTaskSource } = await import('../../shared/notion/notion-task-source')
    const assigneeRelation = { property: 'Assignee', pageIds: ['person-page'] }
    expect(normalizeNotionTaskSource({ ...base, assigneeRelation })).toMatchObject({
      assigneeRelation
    })
    expect(
      normalizeNotionTaskSource({
        ...base,
        assigneeRelation: { property: 'Assignee', pageIds: [] }
      })
    ).not.toHaveProperty('assigneeRelation')
  })
})
