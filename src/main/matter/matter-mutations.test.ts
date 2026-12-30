import { describe, expect, it, vi } from 'vitest'
import { isPlainRecord } from '#shared/validation/plain-record'
import { MatterClient } from './matter-client'
import {
  createMatterIssue,
  setMatterIssueAssignees,
  setMatterIssueStatus,
  updateMatterIssue,
  updateMatterIssueContent
} from './matter-provider'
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
  failNext?: { code: string; message: string }
}

function newState(issues: FakeIssue[] = []): FakeMatter {
  return {
    issues: new Map(issues.map((issue) => [issue.id, issue])),
    assignees: new Map(),
    requests: [],
    createRequests: [],
    createdByRequestId: new Map()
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
