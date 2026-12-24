import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Exec } from '../runner/orca/orca-cli'
import { collectTickets } from './collect'
import type { ExternalConfig } from './config'
import { createNotionReader } from './notion-cards'

const page = (number: number): string => number.toString(16).padStart(32, '0')
const notionPage = (number: number, status: string | null, completed: string | null = null) => ({
  id: page(number).replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-'),
  url: `https://notion.example/${page(number)}`,
  created_time: '2025-11-03T09:00:00.000Z',
  last_edited_time: '2026-02-02T10:00:00.000Z',
  properties: {
    Name: { type: 'title', title: [{ plain_text: `Card ${number}` }] },
    Status: { type: 'status', status: status ? { name: status } : null },
    Id: { type: 'unique_id', unique_id: { prefix: 'AB', number } },
    'Completed At': { type: 'date', date: completed ? { start: completed } : null },
    Priority: { type: 'select', select: { name: 'High' } }
  }
})

describe('collecting tickets from Notion, herdr and GitHub', () => {
  let root: string
  let config: ExternalConfig

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'quibo-external-'))
    config = {
      notion: {
        tokenEnv: 'NOTION_TEST',
        databaseId: 'db',
        idProperty: 'Id',
        statusProperty: 'Status',
        priorityProperty: 'Priority',
        completedProperty: 'Completed At',
        relation: { property: 'Assignee', pageIds: ['person'] }
      },
      herdrTasks: root,
      githubOwner: 'acme',
      heldKeys: ['AB-5'],
      projects: { default: 'Web', byRepo: { api: 'API' } }
    }
  })
  afterEach(() => rm(root, { recursive: true, force: true }))

  const files = async () => (await readdir(root, { recursive: true })).sort()

  const task = async (path: string, state: object | null) => {
    const folder = join(root, path)
    await mkdir(folder, { recursive: true })
    if (state) {
      await writeFile(join(folder, 'state.json'), JSON.stringify(state))
    }
  }

  it('says who has each ticket and how far it is, and sends Notion only queries', async () => {
    await task('AB-1', { phase: 'spec', flow: 'bugfix', prs: [] })
    await writeFile(join(root, 'AB-1', 'research.md'), 'x')
    await task('AB-2', {
      phase: 'verification',
      prs: ['api#20 (open, base main)', { repo: 'web', number: 21, state: 'open' }],
      prFacts: { 'api#20': { state: 'open', checks: 'pending', reviewDecision: 'NONE' } }
    })
    await task('AB-3', { phase: 'implementation', prs: [] })
    await task('AB-4', null)
    await task('AB-5', {
      phase: 'spec',
      prs: [],
      links: { ticket: `https://n.example/x-${page(5)}` }
    })
    await task('AB-16', { phase: 'verification', prs: ['web#61 (merged)', 'web#62 (merged)'] })
    await task('AB-17', { phase: 'verification', prs: ['web#63 (merged)', 'api#20 (open)'] })
    await task('AB-18', { phase: 'verification', prs: ['web#64 (merged)'] })
    await task('AB-19', { phase: 'verification', prs: [] })
    await task('_done/AB-6', { phase: 'done', prs: ['web#60 (merged)'] })
    await task('_done/AB-7', { phase: 'done' })
    await task('_done/AB-8', { phase: 'done' })
    await task('_done/AB-9', { phase: 'done', title: 'Old\none' })
    await task('_done/AB-99', { phase: 'done', synthetic: true })
    await task('_archive/AB-10', null)
    const before = await files()

    const listed = [
      notionPage(1, 'In progress'),
      notionPage(2, 'To test'),
      notionPage(6, 'Deployed', '2026-01-05'),
      notionPage(11, 'Not started'),
      notionPage(12, 'Testing'),
      notionPage(13, 'Somewhere else'),
      notionPage(14, null)
    ]
    const others = [
      notionPage(5, 'Not started'),
      notionPage(7, 'To be deployed'),
      notionPage(8, 'In progress'),
      notionPage(15, 'Blocked'),
      notionPage(16, 'Test in production'),
      notionPage(17, 'To be deployed'),
      notionPage(18, 'To test'),
      notionPage(19, 'To be deployed')
    ]
    const sent: { method: string; path: string; body: string }[] = []
    let refusals = 1
    const request: typeof fetch = async (input, init) => {
      const { pathname } = new URL(String(input))
      sent.push({ method: init?.method ?? 'GET', path: pathname, body: String(init?.body ?? '') })
      if (pathname === '/v1/databases/db') {
        return Response.json({ data_sources: [{ id: 'source' }] })
      }
      if (refusals > 0) {
        refusals -= 1
        return new Response(null, { status: 429, headers: { 'retry-after': '1' } })
      }
      const query: { filter: { or: { relation?: object }[] }; start_cursor?: string } = JSON.parse(
        String(init?.body)
      )
      if (!query.filter.or[0].relation) {
        return Response.json({ results: others, has_more: false })
      }
      return Response.json(
        query.start_cursor
          ? { results: listed.slice(4), has_more: false }
          : { results: listed.slice(0, 4), has_more: true, next_cursor: 'more' }
      )
    }
    const asked: string[] = []
    const exec: Exec = async (program, args) => {
      asked.push([program, ...args].join(' '))
      if (args.includes('acme/web')) {
        return { code: 1, stdout: '' }
      }
      const check = {
        __typename: 'CheckRun',
        name: 'test',
        status: 'COMPLETED',
        conclusion: 'FAILURE'
      }
      const view = { state: 'OPEN', isDraft: true, reviewDecision: '', statusCheckRollup: [check] }
      return { code: 0, stdout: JSON.stringify(view) }
    }
    const projects = [
      { id: 'web-id', name: 'Web', repo: null, folder: null },
      { id: 'api-id', name: 'API', repo: null, folder: null }
    ]
    const notion = createNotionReader(config.notion, 'token', request, async () => {})
    const engine = { projects, keys: ['AB-15'] }
    const { tickets, cards, unread } = await collectTickets(config, engine, notion, exec)

    const standing = tickets.map(({ key, heldBy, phase }) => `${key} ${heldBy ?? 'quibo'} ${phase}`)
    expect(standing).toEqual([
      'AB-1 quibo spec',
      'AB-2 herdr verification',
      'AB-3 herdr implementation',
      'AB-4 herdr unknown',
      'AB-5 herdr spec',
      'AB-6 finished done',
      'AB-7 herdr deploy',
      'AB-8 herdr unknown',
      'AB-9 finished done',
      'AB-10 herdr unknown',
      'AB-11 quibo queued',
      'AB-12 outside verification',
      'AB-13 outside unknown',
      'AB-14 outside unknown',
      'AB-15 quibo queued',
      'AB-16 herdr deploy',
      'AB-17 herdr verification',
      'AB-18 herdr verification',
      'AB-19 herdr verification'
    ])
    const [spec, inFlight] = tickets
    expect(spec).toMatchObject({
      id: page(1),
      title: 'Card 1',
      status: 'In progress',
      workflowName: 'bugfix',
      projectId: 'web-id',
      priority: 2,
      createdAt: '2025-11-03T09:00:00.000Z'
    })
    expect(spec.body).toContain(join(root, 'AB-1', 'research.md'))
    expect(spec.body).toContain('do not restart the research')
    expect(inFlight).toMatchObject({
      projectId: 'api-id',
      pullRequests: [
        { repo: 'api', number: 20, state: 'draft', ci: 'failing', review: 'none' },
        { repo: 'web', number: 21, state: 'open', ci: null, review: null }
      ]
    })
    expect(tickets[8]).toMatchObject({ title: 'Old one', id: null, createdAt: null })
    expect(unread).toEqual(['web#21'])
    const dates = new Map(cards.map(({ key, finishedAt }) => [key, finishedAt]))
    expect(dates.get('AB-6')).toBe('2026-01-05')
    expect(dates.get('AB-7')).toBe('2026-02-02T10:00:00.000Z')

    expect(asked.every((line) => line.startsWith('gh pr view '))).toBe(true)
    // A merged one does not change any more.
    expect(asked.some((line) => line.includes(' 60 '))).toBe(false)
    const paths = sent.map(({ method, path }) => `${method} ${path}`)
    expect(new Set(paths)).toEqual(
      new Set(['GET /v1/databases/db', 'POST /v1/data_sources/source/query'])
    )
    expect(await files()).toEqual(before)
  })

  it('stops when a source cannot be read, instead of bringing in half of it', async () => {
    const projects = [{ id: 'w', name: 'Web', repo: null, folder: null }]
    const alone = { ...config, projects: { default: 'Web', byRepo: {} } }
    const refuse: typeof fetch = async () => new Response(null, { status: 401 })
    const notion = createNotionReader(config.notion, 'secret-token', refuse)
    const collected = collectTickets(alone, { projects, keys: [] }, notion)
    await expect(collected).rejects.toThrow('Notion answered 401')
    const missing = { ...alone, herdrTasks: join(dirname(root), 'quibo-not-here') }
    const none = createNotionReader(config.notion, 't', async () => Response.json({}))
    await expect(collectTickets(missing, { projects, keys: [] }, none)).rejects.toThrow()
  })
})
