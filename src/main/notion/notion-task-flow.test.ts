import { mkdtempSync, readFileSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'
import { normalizeWorkspaceAttachments } from '../../shared/workspace-attachments/workspace-attachment-normalization'
import { WorkspaceLinkedItemSchema } from '../../shared/workspace-attachments/workspace-linked-item-schema'
import { setMainHttpClient } from '../network/http-client'
import { RuntimeNotionCommands } from '../runtime/integrations/notion/runtime-notion-commands'
import { createFakeNotionApi, FAKE_NOTION_TOKEN } from './fake-notion-api.test-fixture'

const rich = (content: string) => [{ type: 'text', plain_text: content, text: { content } }]

function createSyntheticTracker() {
  const statusOf = new Map([
    ['task-1', 'opt-todo'],
    ['task-2', 'opt-todo']
  ])
  const names: Record<string, string> = { 'opt-todo': 'Backlog', 'opt-done': 'Shipped' }
  const page = (id: string, title: string) => ({
    object: 'page',
    id,
    url: `https://www.notion.so/${id}`,
    last_edited_time: '2026-01-02T00:00:00.000Z',
    properties: {
      Name: { id: 'title', type: 'title', title: rich(title) },
      Stage: {
        id: 'st',
        type: 'status',
        status: { id: statusOf.get(id), name: names[statusOf.get(id)!] }
      },
      Owner: { id: 'own', type: 'people', people: [{ name: 'Test Person' }] }
    }
  })
  const titles: Record<string, string> = {
    'task-1': 'Write the parser',
    'task-2': 'Ship the parser'
  }
  const block = (id: string, type: string, content: string, has_children = false) => ({
    id,
    type,
    has_children,
    [type]: { rich_text: rich(content) }
  })
  const list = (results: unknown[], next_cursor: string | null = null) => ({
    results,
    has_more: next_cursor !== null,
    next_cursor
  })
  // Keyed by block id, then by cursor.
  const children: Record<string, Record<string, unknown>> = {
    'task-1': {
      first: list([block('h', 'heading_2', 'Goal')], 'more'),
      more: list([block('b', 'bulleted_list_item', 'Parse input', true)])
    },
    b: { first: list([block('n', 'bulleted_list_item', 'Reject junk')]) }
  }
  const route = (
    pathname: string,
    { method, searchParams, body }: { method: string; searchParams: URLSearchParams; body: unknown }
  ) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bodies the client under test builds
    const sent = body as {
      start_cursor?: string
      filter?: { title: { contains: string } }
      properties: { st: { status: { id: string } } }
    }
    if (pathname === '/v1/search') {
      return sent.start_cursor
        ? list([{ id: 'ds-2', title: [] }])
        : list([{ id: 'ds-1', title: rich('Tracker') }], 'ds-next')
    }
    if (pathname === '/v1/data_sources/ds-1') {
      return {
        properties: {
          Stage: {
            id: 'st',
            name: 'Stage',
            type: 'status',
            status: {
              options: [
                { id: 'opt-todo', name: 'Backlog' },
                { id: 'opt-done', name: 'Shipped' }
              ],
              groups: [
                { name: 'To-do', option_ids: ['opt-todo'] },
                { name: 'Complete', option_ids: ['opt-done'] }
              ]
            }
          },
          Owner: { id: 'own', name: 'Owner', type: 'people' }
        }
      }
    }
    if (pathname === '/v1/data_sources/ds-1/query') {
      const wanted = sent.filter?.title.contains ?? ''
      const matches = Object.keys(titles).filter((id) => titles[id].includes(wanted))
      const at = Number(sent.start_cursor ?? 0)
      return list(
        matches.slice(at, at + 1).map((id) => page(id, titles[id])),
        at + 1 < matches.length ? String(at + 1) : null
      )
    }
    const [, , resource, id] = pathname.split('/')
    if (resource === 'pages' && titles[id]) {
      if (method === 'PATCH') {
        statusOf.set(id, sent.properties.st.status.id)
      }
      return page(id, titles[id])
    }
    if (resource === 'blocks') {
      return children[id]?.[searchParams.get('start_cursor') ?? 'first']
    }
    if (pathname === '/v1/comments') {
      return { object: 'comment', id: 'comment-1' }
    }
    return undefined
  }
  return route
}

let home: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'orca-notion-flow-'))
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  const flip = (bytes: Buffer) => Buffer.from(bytes.map((byte) => byte ^ 0x5a))
  setSecretStore({
    isEncryptionAvailable: () => true,
    encryptString: (plain) => flip(Buffer.from(plain)),
    decryptString: (cipher) => flip(cipher).toString(),
    describeProtectionGap: () => null
  })
})

afterEach(() => {
  setMainHttpClient(null)
  _resetSecretStoreForTests()
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

async function connectAndMap() {
  const api = createFakeNotionApi({ route: createSyntheticTracker() })
  setMainHttpClient(api.client)
  const notion = new RuntimeNotionCommands()
  expect(await notion.notionConnect({ token: FAKE_NOTION_TOKEN })).toMatchObject({ ok: true })
  const listed = await notion.notionListDataSources()
  expect(listed).toEqual({
    ok: true,
    dataSources: [
      { id: 'ds-1', name: 'Tracker' },
      { id: 'ds-2', name: 'Untitled' }
    ],
    truncated: false
  })
  const read = await notion.notionGetDataSourceSchema({ dataSourceId: 'ds-1' })
  if (!read.ok) {
    throw new Error(read.error)
  }
  const [status] = read.schema.statusProperties
  await notion.notionSetTaskMapping({
    repoId: null,
    mapping: {
      dataSourceId: 'ds-1',
      dataSourceName: 'Tracker',
      statusPropertyId: status.id,
      assigneePropertyId: read.schema.peopleProperties[0].id,
      priorityPropertyId: null,
      statusBuckets: Object.fromEntries(
        status.options.map((option) => [option.id, option.suggestedBucket!])
      )
    }
  })
  return { api, notion }
}

it('takes a task from connect to write-back and disconnect', async () => {
  const { api, notion } = await connectAndMap()

  const first = await notion.notionListTasks({ repoId: 'repo-1' })
  expect(first).toMatchObject({ ok: true, tasks: [{ id: 'task-1' }], nextCursor: '1' })
  const second = await notion.notionListTasks({ repoId: 'repo-1', cursor: '1' })
  expect(second).toMatchObject({ ok: true, tasks: [{ id: 'task-2' }], nextCursor: null })
  const found = await notion.notionListTasks({ repoId: 'repo-1', query: 'Ship' })
  expect(found).toMatchObject({ ok: true, tasks: [{ id: 'task-2' }], nextCursor: null })

  const detail = await notion.notionGetTask({ repoId: 'repo-1', pageId: 'task-1' })
  expect(detail).toMatchObject({
    ok: true,
    task: {
      title: 'Write the parser',
      status: 'Backlog',
      bucket: 'todo',
      assignees: ['Test Person']
    },
    markdown: '## Goal\n\n- Parse input\n  - Reject junk',
    statusControl: { currentOptionId: 'opt-todo' },
    truncated: false
  })

  expect(
    await notion.notionUpdateTaskStatus({
      repoId: 'repo-1',
      pageId: 'task-1',
      optionId: 'opt-done'
    })
  ).toEqual({ ok: true, status: { id: 'opt-done', name: 'Shipped', bucket: 'done' } })
  expect(
    await notion.notionAddTaskComment({ pageId: 'task-1', body: 'Synthetic note' })
  ).toMatchObject({ ok: true })
  expect(api.writes).toEqual([
    { properties: { st: { status: { id: 'opt-done' } } } },
    {
      parent: { page_id: 'task-1' },
      rich_text: [{ type: 'text', text: { content: 'Synthetic note' } }]
    }
  ])
  expect(await notion.notionGetTask({ repoId: 'repo-1', pageId: 'task-1' })).toMatchObject({
    task: { status: 'Shipped', bucket: 'done' }
  })

  const stored = readdirSync(join(home, '.orca')).map((name) =>
    readFileSync(join(home, '.orca', name), 'utf8')
  )
  expect(stored.join('')).not.toContain(FAKE_NOTION_TOKEN)

  await notion.notionDisconnect()
  const sent = api.requests.length
  expect(await notion.notionListTasks({ repoId: 'repo-1' })).toEqual({
    ok: false,
    error: 'Notion is not connected.'
  })
  expect(api.requests).toHaveLength(sent)
})

it('keeps each started task as its own persisted link', async () => {
  const { notion } = await connectAndMap()
  const listed: { title: string; url: string }[] = []
  for (const cursor of [undefined, '1']) {
    const result = await notion.notionListTasks({ repoId: null, cursor })
    if (!result.ok) {
      throw new Error(result.error)
    }
    listed.push(...result.tasks)
  }
  // Notion tasks have no number, so the URL alone has to tell them apart after a reload.
  const linked = listed.map((task) => ({
    type: 'issue',
    provider: 'notion',
    number: 0,
    title: task.title,
    url: task.url
  }))
  const reloaded = JSON.parse(JSON.stringify(linked)).map((item: unknown) =>
    WorkspaceLinkedItemSchema.parse(item)
  )
  expect(reloaded).toEqual(linked)
  expect(normalizeWorkspaceAttachments([...reloaded, reloaded[0]])).toMatchObject([
    { provider: 'notion', url: 'https://www.notion.so/task-1' },
    { provider: 'notion', url: 'https://www.notion.so/task-2' }
  ])
})

it('retries a rate-limited write once Notion allows it, but never waits out a long limit', async () => {
  const { api, notion } = await connectAndMap()
  const write = { repoId: null, pageId: 'task-1', body: 'Synthetic note' }

  api.failNext({ status: 429, code: 'rate_limited', retryAfter: '0' })
  let before = api.requests.length
  expect(await notion.notionAddTaskComment(write)).toMatchObject({ ok: true })
  expect(api.requests.slice(before)).toEqual([
    { method: 'POST', path: '/v1/comments' },
    { method: 'POST', path: '/v1/comments' }
  ])

  api.failNext({ status: 429, code: 'rate_limited', retryAfter: '120' })
  before = api.requests.length
  expect(await notion.notionAddTaskComment(write)).toEqual({
    ok: false,
    error: 'Notion is rate limiting requests. Try again shortly.'
  })
  expect(api.requests).toHaveLength(before + 1)
})

it('explains a missing capability, a revoked token and an unreachable network', async () => {
  const { api, notion } = await connectAndMap()

  api.failNext({ status: 403, code: 'restricted_resource' })
  expect(
    await notion.notionAddTaskComment({ pageId: 'task-1', body: 'Synthetic note' })
  ).toMatchObject({ ok: false, error: expect.stringContaining('Insert comments') })

  api.failNext({ status: 401, code: 'unauthorized' })
  expect(await notion.notionListTasks({ repoId: null })).toEqual({
    ok: false,
    error: 'Notion rejected the integration token. Check it and connect again.'
  })

  setMainHttpClient({
    proxySession: () => null,
    fetch: async () => {
      throw new TypeError('fetch failed')
    }
  })
  expect(await notion.notionGetTask({ repoId: null, pageId: 'task-1' })).toEqual({
    ok: false,
    error: 'Could not reach Notion. Check your network and try again.'
  })
})
