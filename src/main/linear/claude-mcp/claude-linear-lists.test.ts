import { describe, expect, it } from 'vitest'
import { claudeLinearIssueFilter } from './claude-linear-issue-filter'
import { parseClaudeLinearIssue, records } from './claude-linear-output'
import { readClaudeLinearPages } from './claude-linear-pages'
import { firstReply, type ClaudeLinearCall } from './claude-linear-session'

const FAILURE = 'Could not read from Linear through Claude Code. Try again.'
const workspace = {
  id: 'org-1',
  organizationId: 'org-1',
  organizationName: 'Example',
  displayName: 'sam',
  email: null,
  viaClaude: true
} as const

const parseId = (row: Record<string, unknown>): { id: string }[] =>
  typeof row.id === 'string' ? [{ id: row.id }] : []

/** A Linear list of `count` rows, described the way `page` says. */
function server(count: number, page: (end: number) => Record<string, unknown>) {
  const calls: unknown[] = []
  const call: ClaudeLinearCall = async (_tool, args) => {
    calls.push([args.skip, args.limit])
    const start = Number(args.skip)
    const end = Math.min(count, start + Number(args.limit))
    const projects = Array.from({ length: end - start }, (_, at) => ({ id: `p${start + at}` }))
    return { projects, ...page(end) }
  }
  const read = (max?: number) =>
    readClaudeLinearPages(call, 'ListProjects', {}, 'projects', parseId, max)
  return { calls, read }
}

describe('paging Linear lists through Claude Code', () => {
  it('reads every page whether the server gives hasMore, a total or neither', async () => {
    for (const page of [
      (end: number) => ({ page: { hasMore: end < 120 } }),
      () => ({ totalCount: 120, page: { offset: 0 } }),
      () => ({})
    ]) {
      const { calls, read } = server(120, page)
      const { items, hasMore } = await read()
      expect(items).toHaveLength(120)
      expect(hasMore).toBe(false)
      expect(calls).toEqual([
        [0, 50],
        [50, 50],
        [100, 50]
      ])
    }
  })

  it('says there is more when it stops at a limit or the server repeats itself', async () => {
    const limited = await server(120, () => ({ totalCount: 120 })).read(60)
    expect(limited.items).toHaveLength(60)
    expect(limited.hasMore).toBe(true)

    const stuck = await readClaudeLinearPages(
      async () => ({ projects: [{ id: 'same' }], page: { hasMore: true } }),
      'ListProjects',
      {},
      'projects',
      parseId
    )
    expect(stuck).toEqual({ items: [{ id: 'same' }], hasMore: true })
  })
})

describe('a Linear read that hangs in Claude Code', () => {
  it('is sent again, but not after a refusal', async () => {
    const replies = [
      new Promise<string>(() => {}),
      Promise.reject(new Error('reset')),
      Promise.resolve('issues')
    ]
    replies[1].catch(() => undefined)
    let sent = 0
    const read = firstReply(
      async () => ({ reply: replies[sent++] }),
      () => false,
      1
    )
    expect(await read).toBe('issues')

    sent = 0
    const refused = firstReply(
      async () => {
        sent += 1
        return { reply: Promise.reject(new Error('permission denied')) }
      },
      () => true
    )
    await expect(refused).rejects.toThrow('permission denied')
    expect(sent).toBe(1)
  })
})

describe('a Linear read whose repeat needs a fresh Claude Code process', () => {
  it('takes the first reply when it arrives before that process is ready', async () => {
    for (const restart of [
      () => new Promise<never>(() => {}),
      () => Promise.reject(new Error('did not start'))
    ]) {
      let answer = (_value: string): void => {}
      const slow = new Promise<string>((resolve) => (answer = resolve))
      let sent = 0
      const read = firstReply(
        async () => {
          sent += 1
          if (sent > 1) {
            setTimeout(answer, 5, 'issues')
            return restart()
          }
          return { reply: slow }
        },
        () => false,
        50
      )
      expect(await read).toBe('issues')
      expect(sent).toBe(2)
    }
  })

  it('fails at once when Claude Code does not start for the first try', async () => {
    let sent = 0
    const read = firstReply(
      async () => {
        sent += 1
        throw new Error('did not start')
      },
      () => false,
      1
    )
    await expect(read).rejects.toThrow('did not start')
    expect(sent).toBe(1)
  })
})

describe('filtering Linear issues through Claude Code', () => {
  const issue = (id: string, teamId: string, status: string, labelIds: string[] = []) => {
    const [parsed] = parseClaudeLinearIssue(
      {
        id,
        identifier: `DEMO-${id}`,
        url: `https://linear.app/example/issue/DEMO-${id}`,
        status,
        statusType: 'started',
        team: { id: teamId },
        labels: labelIds.map((labelId) => ({ id: labelId, name: 'Chore' })),
        updatedAt: '2026-01-02T00:00:00.000Z'
      },
      workspace
    )
    return parsed
  }
  const states: Record<string, unknown> = {
    'state-a': { id: 'state-a', name: 'Doing', team: { id: 'team-a' } },
    'state-b': { id: 'state-b', name: 'Review', team: { id: 'team-b' } }
  }
  const teams: Record<string, unknown> = {
    'team-a': {
      id: 'team-a',
      issueStates: [
        { id: 'state-a', name: 'Doing' },
        { id: 'state-c', name: 'Review' }
      ]
    },
    'team-b': { id: 'team-b', issueStates: [{ id: 'state-b', name: 'Review' }] }
  }
  const call: ClaudeLinearCall = async (_tool, args) => ({
    entities: records(args.entities).flatMap(
      ({ type, id }) => (type === 'Team' ? teams : states)[String(id)] ?? []
    )
  })
  const none = { stateIds: [], priorities: [], assignee: null, labelIds: [] }

  it('asks by name and drops another team\u2019s status of the same name', async () => {
    const matching = await claudeLinearIssueFilter(call, {
      attributeFilter: { ...none, stateIds: ['state-a', 'state-b', 'deleted'], priorities: [0, 2] }
    })
    expect(matching?.filter).toEqual({
      status: { $is: ['Doing', 'Review'] },
      team: { $is: ['team-a', 'team-b'] },
      priority: { $is: ['No priority', 'High'] }
    })
    const kept = await matching?.keep([
      issue('1', 'team-a', 'Doing'),
      issue('2', 'team-a', 'Review'),
      issue('3', 'team-b', 'Review')
    ])
    expect(kept?.map(({ id }) => id)).toEqual(['1', '3'])
  })

  it('keeps labels and teams by id', async () => {
    const matching = await claudeLinearIssueFilter(call, {
      attributeFilter: { ...none, labelIds: ['label-1'], assignee: { kind: 'unassigned' } },
      teamIds: ['team-a']
    })
    expect(matching?.filter).toEqual({
      team: { $is: ['team-a'] },
      labels: { $any: ['label-1'] },
      assignee: { $is: 'missing' }
    })
    const kept = await matching?.keep([
      issue('1', 'team-a', 'Doing', ['label-1']),
      issue('2', 'team-a', 'Doing', ['namesake']),
      issue('3', 'sub-team', 'Doing', ['label-1'])
    ])
    expect(kept?.map(({ id }) => id)).toEqual(['1'])
  })

  it('never widens the list when a status is gone or unreadable', async () => {
    const byState = (id: string) => ({ attributeFilter: { ...none, stateIds: [id] } })
    expect(await claudeLinearIssueFilter(call, byState('deleted'))).toBeNull()
    await expect(
      claudeLinearIssueFilter(async () => ({ entities: [{ id: 'state-a' }] }), byState('state-a'))
    ).rejects.toThrow(FAILURE)
  })
})
