import { describe, expect, it } from 'vitest'
import {
  parseDepartureClassifications,
  parseGitHubMergeQueueResponse
} from './github-merge-queue-query'

type Node = Record<string, unknown> | null

function response(
  viewer: string,
  nodes: Node[] | null,
  extra: Record<string, unknown> = {}
): string {
  return JSON.stringify({
    data: {
      viewer: { login: viewer },
      repository: {
        defaultBranchRef: { name: 'main' },
        mergeQueue:
          nodes === null
            ? null
            : {
                url: 'https://github.com/o/r/queue/main',
                entries: { totalCount: nodes.length, nodes }
              },
        ...extra
      }
    }
  })
}

function entry(position: number, overrides: Record<string, unknown> = {}): Node {
  return {
    position,
    state: 'QUEUED',
    estimatedTimeToMerge: null,
    enqueuedAt: '2026-12-17T10:00:00Z',
    enqueuer: { login: 'someone' },
    headCommit: { oid: `sha${position}`, statusCheckRollup: { state: 'PENDING' } },
    pullRequest: {
      number: 100 + position,
      title: `PR ${position}`,
      url: `https://github.com/o/r/pull/${100 + position}`,
      author: { login: 'someone' }
    },
    ...overrides
  }
}

describe('parseGitHubMergeQueueResponse', () => {
  it('parses entries sorted by position and maps state/eta/sha', () => {
    const parsed = parseGitHubMergeQueueResponse(
      response('jeff', [
        entry(2),
        entry(1, {
          state: 'AWAITING_CHECKS',
          estimatedTimeToMerge: 240,
          headCommit: { oid: 'abc', statusCheckRollup: { state: 'FAILURE' } }
        })
      ]),
      'main'
    )
    expect(parsed.defaultBranch).toBe('main')
    expect(parsed.queue?.totalCount).toBe(2)
    expect(parsed.queue?.entries.map((e) => e.position)).toEqual([1, 2])
    expect(parsed.queue?.entries[0]).toMatchObject({
      prNumber: 101,
      state: 'running',
      etaSeconds: 240,
      testCommitSha: 'abc',
      checks: 'failure'
    })
    expect(parsed.queue?.entries[1]).toMatchObject({ state: 'waiting', checks: 'pending' })
  })

  it('marks mine by author when enqueuer is null, case-insensitive', () => {
    const parsed = parseGitHubMergeQueueResponse(
      response('Jeff', [
        entry(1, {
          enqueuer: null,
          pullRequest: { number: 7, title: 't', url: 'u', author: { login: 'jeff' } }
        }),
        entry(2)
      ]),
      'main'
    )
    expect(parsed.queue?.entries.map((e) => e.mine)).toEqual([true, false])
  })

  it('parses a null mergeQueue as no-queue', () => {
    const parsed = parseGitHubMergeQueueResponse(response('jeff', null), 'main')
    expect(parsed.queue).toBeNull()
    expect(parsed.defaultBranch).toBe('main')
    expect(parsed.viewer).toBe('jeff')
  })

  it('tolerates null nodes and missing pullRequest', () => {
    const parsed = parseGitHubMergeQueueResponse(
      response('jeff', [null, entry(1, { pullRequest: null }), entry(2)]),
      'main'
    )
    expect(parsed.queue?.entries.map((e) => e.prNumber)).toEqual([102])
  })
})

describe('parseDepartureClassifications', () => {
  it('classifies merged, removed with reason, and unproven exits as unknown', () => {
    const stdout = JSON.stringify({
      data: {
        repository: {
          pr1: { merged: true, timelineItems: { nodes: [] } },
          pr2: {
            merged: false,
            timelineItems: {
              nodes: [{ reason: 'CI failed', createdAt: '2026-12-17T10:05:00Z' }]
            }
          },
          pr3: { merged: false, timelineItems: { nodes: [] } },
          pr4: null
        }
      }
    })
    const departed = [1, 2, 3, 4, 5].map((prNumber) => ({
      prNumber,
      enqueuedAt: '2026-12-17T10:00:00Z'
    }))
    expect(parseDepartureClassifications(stdout, departed)).toEqual([
      { prNumber: 1, kind: 'merged', reason: null },
      { prNumber: 2, kind: 'removed', reason: 'CI failed' },
      { prNumber: 3, kind: 'unknown' },
      { prNumber: 4, kind: 'unknown' },
      { prNumber: 5, kind: 'unknown' }
    ])
  })

  it('ignores a removal event from before this queue visit', () => {
    const stdout = JSON.stringify({
      data: {
        repository: {
          pr9: {
            merged: false,
            timelineItems: {
              nodes: [{ reason: 'old failure', createdAt: '2026-12-10T09:00:00Z' }]
            }
          }
        }
      }
    })
    expect(
      parseDepartureClassifications(stdout, [{ prNumber: 9, enqueuedAt: '2026-12-17T10:00:00Z' }])
    ).toEqual([{ prNumber: 9, kind: 'unknown' }])
  })
})
