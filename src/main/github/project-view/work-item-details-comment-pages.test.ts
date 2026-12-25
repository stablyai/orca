import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GitHubProjectViewError } from '../../../shared/github/projects/project-result-types'
import { getWorkItemDetailsBySlug } from './work-item-details'

const { runGraphqlMock } = vi.hoisted(() => ({ runGraphqlMock: vi.fn() }))

vi.mock('./project-graphql', () => ({ runGraphql: runGraphqlMock }))

const PAGE_SIZE = 100
const serverError: GitHubProjectViewError = { type: 'unknown', message: 'GitHub failed' }

function comment(index: number) {
  return {
    id: `IC_${index}`,
    databaseId: 1000 + index,
    author: { login: `user${index}`, avatarUrl: '', __typename: 'User' },
    body: `comment ${index}`,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
    url: `https://github.com/acme/app/issues/7#issuecomment-${1000 + index}`
  }
}

function commentsPage(total: number, offset: number) {
  const end = Math.min(total, offset + PAGE_SIZE)
  return {
    pageInfo: { hasNextPage: end < total, endCursor: end < total ? `cursor-${end}` : null },
    nodes: Array.from({ length: end - offset }, (_, i) => comment(offset + i))
  }
}

/** A fake GitHub serving `total` comments, oldest first, 100 per page. */
function serveComments(
  total: number,
  options: { failAtCursor?: string; repeatCursor?: boolean; htmlErrorPath?: unknown[] } = {}
): void {
  runGraphqlMock.mockImplementation(
    async (query: string, vars: { owner: string; repo: string; num: number; cursor?: string }) => {
      const field = query.includes('pullRequest(') ? 'pullRequest' : 'issue'
      if (vars.cursor !== undefined) {
        if (vars.cursor === options.failAtCursor) {
          return {
            ok: false,
            error: serverError,
            raw: { stderr: '', stdout: JSON.stringify({ errors: [{ message: 'boom' }] }) }
          }
        }
        if (vars.owner !== 'acme' || vars.repo !== 'app' || vars.num !== 7) {
          return { ok: true, data: { repository: null } }
        }
        const page = commentsPage(total, Number(vars.cursor.replace('cursor-', '')))
        if (options.repeatCursor) {
          page.pageInfo = { hasNextPage: true, endCursor: vars.cursor }
        }
        const data = { repository: { [field]: { comments: page } } }
        if (options.htmlErrorPath) {
          // GitHub keeps the comment's body but fails its rendered HTML; runGraphql reports a failed read.
          return {
            ok: false,
            error: serverError,
            raw: {
              stderr: '',
              stdout: JSON.stringify({
                data,
                errors: [{ message: 'render failed', path: options.htmlErrorPath }]
              })
            }
          }
        }
        return { ok: true, data }
      }
      const content = {
        id: 'NODE_7',
        number: 7,
        title: 'Long thread',
        url: 'https://github.com/acme/app/issues/7',
        state: 'OPEN',
        updatedAt: '2026-01-02T00:00:00Z',
        body: 'body',
        author: { login: 'octo' },
        comments: commentsPage(total, 0)
      }
      return {
        ok: true,
        data: {
          repository: { [field]: content }
        }
      }
    }
  )
}

const read = (type: 'issue' | 'pr') =>
  getWorkItemDetailsBySlug({ owner: 'acme', repo: 'app', number: 7, type })

describe('project item dialog comments past the first page', () => {
  beforeEach(() => {
    runGraphqlMock.mockReset()
  })

  it.each(['issue', 'pr'] as const)('returns every %s comment, newest last', async (type) => {
    serveComments(150)
    const result = await read(type)
    expect(result.ok).toBe(true)
    if (!result.ok) {
      return
    }
    expect(result.details.comments).toHaveLength(150)
    expect(result.details.comments.at(-1)?.body).toBe('comment 149')
    expect(new Set(result.details.comments.map((c) => c.id)).size).toBe(150)
    expect(runGraphqlMock).toHaveBeenCalledTimes(2)
  })

  it.each(['issue', 'pr'] as const)('reads a %s with 100 comments in one request', async (type) => {
    serveComments(100)
    const result = await read(type)
    expect(result.ok && result.details.comments).toHaveLength(100)
    expect(runGraphqlMock).toHaveBeenCalledTimes(1)
  })

  it('fails instead of showing a short thread when a later page fails', async () => {
    serveComments(250, { failAtCursor: 'cursor-200' })
    await expect(read('issue')).resolves.toEqual({ ok: false, error: serverError })
  })

  it.each(['issue', 'pr'] as const)(
    'keeps a later %s page whose only error is a comment bodyHTML render',
    async (type) => {
      const field = type === 'issue' ? 'issue' : 'pullRequest'
      serveComments(150, {
        htmlErrorPath: ['repository', field, 'comments', 'nodes', 0, 'bodyHTML']
      })
      const result = await read(type)
      expect(result.ok && result.details.comments).toHaveLength(150)
      expect(result.ok && result.details.comments[100]?.body).toBe('comment 100')
    }
  )

  it.each([
    ['another field', ['repository', 'issue', 'comments', 'nodes', 0, 'author']],
    ['a comment past the page', ['repository', 'issue', 'comments', 'nodes', 99, 'bodyHTML']]
  ])('still fails a later page whose error is on %s', async (_, path) => {
    serveComments(150, { htmlErrorPath: path })
    await expect(read('issue')).resolves.toEqual({ ok: false, error: serverError })
  })

  it('stops when GitHub repeats a comment cursor', async () => {
    serveComments(150, { repeatCursor: true })
    const result = await read('issue')
    expect(result.ok).toBe(false)
    expect(runGraphqlMock).toHaveBeenCalledTimes(2)
  })

  it.each(['issue', 'pr'] as const)('keeps why GitHub hides a %s comment', async (type) => {
    const field = type === 'issue' ? 'issue' : 'pullRequest'
    runGraphqlMock.mockResolvedValue({
      ok: true,
      data: {
        repository: {
          [field]: {
            id: 'NODE_7',
            number: 7,
            title: 't',
            url: 'https://github.com/acme/app/issues/7',
            state: 'OPEN',
            updatedAt: '2026-01-02T00:00:00Z',
            body: 'body',
            author: { login: 'octo' },
            comments: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                { ...comment(0), isMinimized: true, minimizedReason: 'off-topic' },
                comment(1)
              ]
            }
          }
        }
      }
    })
    const result = await read(type)
    expect(result.ok).toBe(true)
    if (!result.ok) {
      return
    }
    expect(result.details.comments[0]?.hiddenReason).toBe('off-topic')
    expect(result.details.comments[1]?.hiddenReason).toBeUndefined()
  })
})
