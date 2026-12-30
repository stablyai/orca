import { describe, expect, it, vi } from 'vitest'
import { isPlainRecord } from '#shared/validation/plain-record'
import { MatterClient } from './matter-client'
import {
  createMatterIssue,
  getMatterIssue,
  setMatterIssueAssignees,
  setMatterIssueStatus,
  updateMatterIssue,
  updateMatterIssueContent
} from './matter-provider'
import { mapMatterActivity } from './matter-dto-mapper'
import { MATTER_METHODS } from '../runtime/rpc/methods/integrations/matter/matter'

type FakeIssue = {
  id: string
  workspaceId: string
  projectId?: string
  title: string
  status: string
  issueType: string
  priority?: string
  areas?: string[]
  labels?: string[]
  rev: number
  contentRev: number
  createdAt: number
  updatedAt: number
  md?: string
}

type FakeMatter = {
  issues: Map<string, FakeIssue>
  assignees: Map<string, string[]>
  requests: unknown[]
  createRequests: string[]
  createdByRequestId: Map<string, string>
  activity: unknown[]
  activityRequests: unknown[]
  failNext?: { code: string; message: string }
}

function newState(issues: FakeIssue[] = []): FakeMatter {
  return {
    issues: new Map(issues.map((issue) => [issue.id, issue])),
    assignees: new Map(),
    requests: [],
    createRequests: [],
    createdByRequestId: new Map(),
    activity: [],
    activityRequests: []
  }
}

function assignedState(memberIds: string[]): FakeMatter {
  const state = newState([makeIssue()])
  state.assignees.set('ISS-1', memberIds)
  return state
}

function makeIssue(overrides: Partial<FakeIssue> = {}): FakeIssue {
  return {
    id: 'ISS-1',
    workspaceId: 'ws-1',
    projectId: 'PRJ-1',
    title: 'Original title',
    status: 'todo',
    issueType: 'task',
    priority: 'p2',
    areas: ['area/backend'],
    labels: ['bug'],
    rev: 3,
    contentRev: 2,
    createdAt: 1,
    updatedAt: 2,
    md: 'original body',
    ...overrides
  }
}

function jsonResponse(body: unknown): Response {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests only read status/json from this minimal Response stand-in.
  return { status: 200, json: async () => body } as unknown as Response
}

function recordOf(value: unknown): Record<string, unknown> {
  return isPlainRecord(value) ? value : {}
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []
}

function fakeFetch(state: FakeMatter): typeof fetch {
  return async (url, init) => {
    const method = String(url).split('/api/')[1]
    const body = recordOf(JSON.parse(String(init?.body ?? '{}')))
    const args = recordOf(body['args'])
    state.requests.push({ method, args })
    const ok = (value: unknown) => jsonResponse({ ok: true, value })
    if (state.failNext && method !== 'matterIdentity/listMembers') {
      const failure = state.failNext
      state.failNext = undefined
      return jsonResponse({ ok: false, error: failure })
    }
    if (method === 'matterIdentity/listMembers') {
      return ok([{ userId: 'u1', name: 'Ada', email: 'ada@example.com' }])
    }
    if (method === 'matterIssues/getActivity') {
      state.activityRequests.push(args)
      if (!isPlainRecord(args['request'])) {
        return jsonResponse({
          ok: false,
          error: { code: 'http/invalid-request', message: 'args.request is required' }
        })
      }
      return ok({ items: state.activity })
    }
    if (method === 'matterIssues/get') {
      const issue = state.issues.get(String(args.issueId))
      return ok({
        issue,
        assignees: state.assignees.get(String(args.issueId)) ?? [],
        links: []
      })
    }
    const request = recordOf(args['request'])
    if (method === 'matterIssues/create') {
      const requestId = String(request['requestId'])
      state.createRequests.push(requestId)
      const existingId = state.createdByRequestId.get(requestId)
      if (existingId) {
        return ok(state.issues.get(existingId))
      }
      const id = `ISS-${100 + state.issues.size}`
      const created = makeIssue({
        id,
        title: String(request['title']),
        status: 'todo',
        issueType: String(request['issueType']),
        projectId: typeof request['projectId'] === 'string' ? request['projectId'] : undefined,
        priority: typeof request['priority'] === 'string' ? request['priority'] : undefined,
        labels: stringList(request['labels']),
        rev: 1,
        contentRev: 1,
        md: typeof request['md'] === 'string' ? request['md'] : undefined
      })
      state.issues.set(id, created)
      state.createdByRequestId.set(requestId, id)
      const ids = stringList(request['assignees'])
      state.assignees.set(id, ids)
      return ok(created)
    }
    const issueId = String(request['issueId'] ?? args.issueId)
    const current = state.issues.get(issueId)
    if (!current) {
      throw new Error(`unknown issue ${issueId}`)
    }
    if (method === 'matterIssues/update') {
      if (Number(request['baseRev']) !== current.rev) {
        return jsonResponse({
          ok: false,
          error: {
            code: 'issue/conflict',
            message: `issue ${issueId} is at rev ${current.rev}, not ${String(request['baseRev'])}`
          }
        })
      }
      const patch = recordOf(request['patch'])
      const next: FakeIssue = {
        ...current,
        ...(typeof patch['title'] === 'string' ? { title: patch['title'] } : {}),
        ...(typeof patch['priority'] === 'string' ? { priority: patch['priority'] } : {}),
        ...(Array.isArray(patch['labels']) ? { labels: stringList(patch['labels']) } : {}),
        ...(Array.isArray(patch['areas']) ? { areas: stringList(patch['areas']) } : {}),
        rev: current.rev + 1
      }
      state.issues.set(issueId, next)
      return ok(next)
    }
    if (method === 'matterIssues/updateContent') {
      if (Number(request['baseContentRev']) !== current.contentRev) {
        return jsonResponse({
          ok: false,
          error: {
            code: 'issue/conflict',
            message: `issue ${issueId} is at contentRev ${current.contentRev}, not ${String(request['baseContentRev'])}`
          }
        })
      }
      const next: FakeIssue = {
        ...current,
        md: String(request['md'] ?? ''),
        contentRev: current.contentRev + 1
      }
      state.issues.set(issueId, next)
      return ok(next)
    }
    if (method === 'matterIssues/setStatus') {
      if (Number(request['baseRev']) !== current.rev) {
        return jsonResponse({
          ok: false,
          error: {
            code: 'issue/conflict',
            message: `issue ${issueId} is at rev ${current.rev}, not ${String(request['baseRev'])}`
          }
        })
      }
      const next: FakeIssue = {
        ...current,
        status: String(request['status']),
        rev: current.rev + 1
      }
      state.issues.set(issueId, next)
      return ok(next)
    }
    if (method === 'matterIssues/setAssignees') {
      const memberIds = stringList(request['memberIds'])
      state.assignees.set(issueId, memberIds)
      return ok(memberIds)
    }
    throw new Error(`unhandled ${method}`)
  }
}

const settings = { matterBaseUrl: 'http://matter.local:3211', matterToken: 'pat-test' }

function withFake(state: FakeMatter): void {
  vi.stubGlobal('fetch', fakeFetch(state))
}

describe('Matter write-back', () => {
  it('maps a stale baseRev conflict to matter.conflict without overwriting the issue', async () => {
    const state: FakeMatter = newState([makeIssue()])
    withFake(state)
    const result = await updateMatterIssue(settings, {
      issueId: 'ISS-1',
      baseRev: 2,
      patch: { title: 'Stale title' }
    })
    expect(result).toMatchObject({ ok: false, errorCode: 'matter.conflict' })
    expect(state.issues.get('ISS-1')?.title).toBe('Original title')
    expect(state.issues.get('ISS-1')?.rev).toBe(3)
  })

  it('maps a stale baseContentRev conflict without overwriting the body', async () => {
    const state: FakeMatter = newState([makeIssue()])
    withFake(state)
    const result = await updateMatterIssueContent(settings, {
      issueId: 'ISS-1',
      baseContentRev: 1,
      md: 'stale body'
    })
    expect(result).toMatchObject({ ok: false, errorCode: 'matter.conflict' })
    expect(state.issues.get('ISS-1')?.md).toBe('original body')
  })

  it('maps a stale setStatus baseRev to matter.conflict and keeps the status', async () => {
    const state: FakeMatter = newState([makeIssue()])
    withFake(state)
    const result = await setMatterIssueStatus(settings, {
      issueId: 'ISS-1',
      baseRev: 1,
      status: 'done'
    })
    expect(result).toMatchObject({ ok: false, errorCode: 'matter.conflict' })
    expect(state.issues.get('ISS-1')?.status).toBe('todo')
  })

  it('writes title/priority/labels/areas with the current rev and returns the new issue', async () => {
    const state: FakeMatter = assignedState(['u1'])
    withFake(state)
    const result = await updateMatterIssue(settings, {
      issueId: 'ISS-1',
      baseRev: 3,
      patch: { title: 'New title', priority: 'p1', labels: ['ui'], areas: ['area/web'] }
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.issue.rev).toBe(4)
      expect(result.issue.title).toBe('New title')
      expect(result.issue.priority).toBe('p1')
      expect(result.issue.labels).toEqual(['ui'])
      expect(result.issue.areas).toEqual(['area/web'])
      expect(result.issue.assignees).toEqual(['u1'])
    }
  })

  it('sets status and assigns members through Matter endpoints', async () => {
    const state: FakeMatter = assignedState([])
    withFake(state)
    const status = await setMatterIssueStatus(settings, {
      issueId: 'ISS-1',
      baseRev: 3,
      status: 'in_review'
    })
    expect(status.ok && status.issue.status === 'in_review' && status.issue.rev === 4).toBe(true)
    const assigned = await setMatterIssueAssignees(settings, {
      issueId: 'ISS-1',
      memberIds: ['u1']
    })
    expect(assigned.ok && assigned.issue.assignees.join(',') === 'u1').toBe(true)
    expect(assigned.ok && assigned.issue.assigneeNames?.join(',') === 'Ada').toBe(true)
  })

  it('rejects an unknown Matter status locally', async () => {
    const state: FakeMatter = newState([makeIssue()])
    withFake(state)
    const result = await setMatterIssueStatus(settings, {
      issueId: 'ISS-1',
      baseRev: 3,
      status: 'bogus'
    })
    expect(result).toMatchObject({ ok: false, errorCode: 'matter.requestFailed' })
    expect(state.requests.length).toBe(0)
  })

  it('maps Matter unauthorized failures to matter.notAuthorized', async () => {
    const state: FakeMatter = newState([makeIssue()])
    state.failNext = {
      code: 'identity/forbidden',
      message: 'role member may not call matterIssues/update'
    }
    withFake(state)
    const result = await updateMatterIssue(settings, {
      issueId: 'ISS-1',
      baseRev: 3,
      patch: { title: 'x' }
    })
    expect(result).toMatchObject({ ok: false, errorCode: 'matter.notAuthorized' })
  })

  it('returns matter.notConfigured when no URL or token is saved', async () => {
    withFake(newState())
    const result = await createMatterIssue(
      { matterBaseUrl: '', matterToken: '' },
      { requestId: 'r1', title: 'T', issueType: 'task' }
    )
    expect(result).toMatchObject({ ok: false, errorCode: 'matter.notConfigured' })
    const update = await updateMatterIssue(
      { matterBaseUrl: 'http://matter.local:3211', matterToken: '' },
      { issueId: 'ISS-1', baseRev: 1, patch: { title: 'T' } }
    )
    expect(update).toMatchObject({ ok: false, errorCode: 'matter.notConfigured' })
  })

  it('creates an issue with Matter requestId idempotency and returns the DTO', async () => {
    const state: FakeMatter = newState()
    withFake(state)
    const first = await createMatterIssue(settings, {
      requestId: 'req-1',
      title: 'First issue',
      issueType: 'bug',
      projectId: 'PRJ-1',
      md: 'Body',
      priority: 'p1',
      labels: ['ui']
    })
    expect(first.ok).toBe(true)
    if (!first.ok) {
      return
    }
    expect(first.issue.title).toBe('First issue')
    expect(first.issue.projectId).toBe('PRJ-1')
    expect(first.issue.url).toBe('http://matter.local:3211/?issue=ISS-100')
    // Same requestId replays the first issue: the Matter server maps it to one issue.
    const replay = await createMatterIssue(settings, {
      requestId: 'req-1',
      title: 'First issue',
      issueType: 'bug',
      projectId: 'PRJ-1'
    })
    expect(replay.ok && replay.issue.id === first.issue.id).toBe(true)
    expect(state.createRequests).toEqual(['req-1', 'req-1'])
    expect(state.issues.size).toBe(1)
  })
})

describe('Matter write-back RPC', () => {
  type MatterMethod = (typeof MATTER_METHODS)[number]
  const method = (name: string): MatterMethod => {
    const found = MATTER_METHODS.find((candidate) => candidate.name === name)
    if (!found) {
      throw new Error(`missing method ${name}`)
    }
    return found
  }
  const call = (name: string, params: unknown): Promise<unknown> => {
    const handler = method(name).handler
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests pass raw params to the handler union; the dispatcher normally narrows by method name.
    return (handler as (p: unknown, ctx: unknown) => Promise<unknown>)(params, context)
  }
  const runtime = {
    parts: {
      host: {
        store: {
          getSettings: () => settings,
          updateSettings: () => undefined
        }
      }
    }
  }
  const context = { runtime, caller: { kind: 'desktop' } }

  it('dedupes one clientWriteId so a lost-reply retry does not create a second issue', async () => {
    const state: FakeMatter = newState()
    withFake(state)
    const params = {
      title: 'Idempotent',
      issueType: 'task',
      projectId: 'PRJ-1',
      clientWriteId: 'write-1'
    }
    const first = await call('matter.createIssue', params)
    const second = await call('matter.createIssue', params)
    expect(first).toMatchObject({ ok: true, issue: { title: 'Idempotent' } })
    expect(second).toEqual(first)
    // Both calls carry the same Matter requestId; Matter's own idempotency store returns the first issue.
    expect(state.createRequests).toEqual(['write-1', 'write-1'])
    expect(state.issues.size).toBe(1)
  })

  it('does not replay a failed write from cache so a retry reaches Matter', async () => {
    const state: FakeMatter = newState()
    state.failNext = { code: 'http/unreachable', message: 'offline' }
    withFake(state)
    const params = {
      title: 'Retry after failure',
      issueType: 'task',
      projectId: 'PRJ-1',
      clientWriteId: 'write-fail'
    }
    const failed = await call('matter.createIssue', params)
    expect(failed).toMatchObject({ ok: false, errorCode: 'matter.requestFailed' })
    const retried = await call('matter.createIssue', params)
    expect(retried).toMatchObject({ ok: true, issue: { title: 'Retry after failure' } })
    expect(state.createRequests).toEqual(['write-fail'])
    expect(state.issues.size).toBe(1)
  })

  it('reads workspaceId from the Matter getWorkspace workspaceId field', async () => {
    const state: FakeMatter = newState()
    withFake(state)
    const store = {
      getSettings: () => ({
        ...settings,
        matterBaseUrl: 'http://matter.local:3211',
        matterToken: 'pat-test'
      })
    }
    const baseFetch = fakeFetch(state)
    vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
      const method = String(url).split('/api/')[1]
      if (method === 'matterIdentity/whoami') {
        return jsonResponse({
          ok: true,
          value: { userId: 'u1', name: 'Ada', email: 'ada@example.com', workspaceId: '' }
        })
      }
      if (method === 'matterIdentity/getWorkspace') {
        return jsonResponse({
          ok: true,
          value: { workspaceId: 'WS-42', name: 'Matter Workspace', slug: 'matter' }
        })
      }
      return baseFetch(url, init)
    })
    const statusRuntime = { parts: { host: { store } } }
    const statusContext = { runtime: statusRuntime, caller: { kind: 'desktop' } }
    const handler = method('matter.status').handler
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test invokes the handler directly with a minimal runtime stub, as other method tests do.
    const status = await (handler as (p: unknown, ctx: unknown) => Promise<unknown>)(
      undefined,
      statusContext
    )
    expect(status).toMatchObject({
      connected: true,
      workspaceId: 'WS-42',
      workspaceName: 'Matter Workspace'
    })
  })

  it('keeps setAssignees successful when the detail read-back fails', async () => {
    const state: FakeMatter = assignedState([])
    const baseFetch = fakeFetch(state)
    let failRead = false
    vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
      const method = String(url).split('/api/')[1]
      if (method === 'matterIssues/get' && failRead) {
        return jsonResponse({ ok: false, error: { code: 'http/unreachable', message: 'offline' } })
      }
      if (method === 'matterIssues/setAssignees') {
        failRead = true
      }
      return baseFetch(url, init)
    })
    const result = await setMatterIssueAssignees(settings, {
      issueId: 'ISS-1',
      memberIds: ['u1']
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.issue.id).toBe('ISS-1')
      expect(result.issue.assignees).toEqual(['u1'])
      expect(result.issue.assigneeNames).toEqual(['Ada'])
    }
  })

  it('skips setAssignees when the pre-write detail read fails instead of writing blind', async () => {
    const state: FakeMatter = assignedState(['u1'])
    withFake(state)
    vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
      const method = String(url).split('/api/')[1]
      if (method === 'matterIssues/get') {
        return jsonResponse({ ok: false, error: { code: 'http/unreachable', message: 'offline' } })
      }
      return fakeFetch(state)(url, init)
    })
    const result = await setMatterIssueAssignees(settings, {
      issueId: 'ISS-1',
      memberIds: ['u2']
    })
    expect(result).toMatchObject({ ok: false, errorCode: 'matter.requestFailed' })
    expect(state.assignees.get('ISS-1')).toEqual(['u1'])
    expect(
      state.requests.some((entry) => recordOf(entry)['method'] === 'matterIssues/setAssignees')
    ).toBe(false)
  })

  it('keeps the request timeout armed through the response body read', async () => {
    vi.stubGlobal('fetch', async (_url: string | URL | Request, init?: RequestInit) => {
      const signal = init?.signal
      return {
        status: 200,
        json: () =>
          new Promise((_resolve, reject) => {
            signal?.addEventListener('abort', () => reject(new Error('aborted')))
          })
      }
    })
    const client = new MatterClient({
      baseUrl: 'http://matter.local:3211',
      token: 'pat-test',
      timeoutMs: 10
    })
    await expect(client.whoami()).rejects.toMatchObject({
      code: 'http/unreachable',
      message: 'Matter request timed out.'
    })
  })

  it('forwards a conflict result through the RPC handler', async () => {
    const state: FakeMatter = newState([makeIssue()])
    withFake(state)
    const result = await call('matter.updateIssue', {
      issueId: 'ISS-1',
      baseRev: 1,
      patch: { title: 'Stale' }
    })
    expect(result).toMatchObject({ ok: false, errorCode: 'matter.conflict' })
  })

  it('keeps the stored URL and token unchanged when testConnection fails for a new URL', async () => {
    const state: FakeMatter = newState()
    withFake(state)
    let store: { matterBaseUrl: string; matterToken: string } = {
      matterBaseUrl: 'http://old.matter.local:3211',
      matterToken: 'old-token'
    }
    const runtime = {
      parts: {
        host: {
          store: {
            getSettings: () => store,
            updateSettings: (patch: Partial<typeof store>) => {
              store = { ...store, ...patch }
              return store
            }
          }
        }
      }
    }
    vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
      const method = String(url).split('/api/')[1]
      if (method === 'matterIdentity/whoami') {
        return jsonResponse({
          ok: false,
          error: { code: 'identity/unauthorized', message: 'bad token' }
        })
      }
      return fakeFetch(state)(url, init)
    })
    const handler = method('matter.testConnection').handler
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test invokes the handler directly with a minimal runtime stub, as other method tests do.
    const result = await (handler as (p: unknown, ctx: unknown) => Promise<unknown>)(
      { baseUrl: 'http://new.matter.local:3211', token: 'new-token' },
      { runtime, caller: { kind: 'desktop' } }
    )
    expect(result).toMatchObject({ ok: false, errorCode: 'matter.notAuthorized' })
    expect(store).toEqual({
      matterBaseUrl: 'http://old.matter.local:3211',
      matterToken: 'old-token'
    })
  })

  it('routes a single write to the configured Matter service', async () => {
    const state: FakeMatter = assignedState([])
    withFake(state)
    const result = await call('matter.setStatus', {
      issueId: 'ISS-1',
      baseRev: 3,
      status: 'done'
    })
    expect(result).toMatchObject({ ok: true, issue: { status: 'done' } })
    expect(
      state.requests.some((entry) => recordOf(entry)['method'] === 'matterIssues/setStatus')
    ).toBe(true)
  })

  it('keeps the Matter client bearer header off direct calls without a token', async () => {
    const state: FakeMatter = newState()
    withFake(state)
    const client = new MatterClient({ baseUrl: 'http://matter.local:3211', token: '' })
    await expect(client.whoami()).rejects.toMatchObject({ code: 'identity/unauthorized' })
  })
})

describe('Matter activity', () => {
  it('wraps getActivity args in request and surfaces activity items', async () => {
    const state = newState([makeIssue()])
    state.activity = [
      {
        id: 'matter:activity:1',
        source: 'matter',
        kind: 'comment',
        eventType: 'comment/created',
        seq: 1,
        actorId: 'u1',
        actorName: 'Ada',
        at: 100,
        payloadJson: JSON.stringify({ commentId: 'CMT-1', md: 'First comment' })
      }
    ]
    withFake(state)
    const result = await getMatterIssue(settings, 'ISS-1')
    expect(result.ok).toBe(true)
    if (!result.ok) {
      return
    }
    expect(state.activityRequests).toHaveLength(1)
    expect(recordOf(recordOf(state.activityRequests[0])['request'])['issueId']).toBe('ISS-1')
    expect(recordOf(recordOf(state.activityRequests[0])['request'])['limit']).toBe(50)
    expect(result.activity.items).toHaveLength(1)
    expect(result.activity.items[0]).toMatchObject({
      eventType: 'comment/created',
      actorName: 'Ada',
      body: 'First comment'
    })
  })

  it('maps comment, bot step, bot report and ask payloads to item bodies', () => {
    const items = mapMatterActivity([
      {
        id: 'a',
        eventType: 'comment/created',
        payloadJson: JSON.stringify({ commentId: 'CMT-1', md: '评论正文' })
      },
      {
        id: 'b',
        eventType: 'bots/step',
        payloadJson: JSON.stringify({ content: 'Read the code', status: 'active' })
      },
      {
        id: 'c',
        eventType: 'bots/report',
        payloadJson: JSON.stringify({ summary: 'All tests pass', status: 'succeeded' })
      },
      {
        id: 'd',
        eventType: 'bots/ask',
        payloadJson: JSON.stringify({
          question: 'Which branch?',
          steps: [{ question: 'Which branch?' }]
        })
      },
      {
        id: 'e',
        eventType: 'bots/ask',
        payloadJson: JSON.stringify({ steps: [{ question: 'Pick one' }] })
      },
      {
        id: 'f',
        eventType: 'issue/created',
        payloadJson: JSON.stringify({ title: 'T', status: 'todo' })
      }
    ])
    expect(items.map((item) => item.body ?? null)).toEqual([
      '评论正文',
      'Read the code',
      'All tests pass',
      'Which branch?',
      'Pick one',
      null
    ])
  })
})
