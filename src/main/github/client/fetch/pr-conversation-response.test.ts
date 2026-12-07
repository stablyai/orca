import { describe, expect, it } from 'vitest'

import { parsePRConversationResponse } from './pr-conversation-response'

type ThreadInput = {
  id: string
  databaseId: number
  line: number | null
  startLine?: number | null
  originalLine: number
  originalStartLine?: number | null
  diffSide?: string | null
}

function envelope(threads: ThreadInput[]): string {
  return JSON.stringify({
    data: {
      repository: {
        pullRequest: {
          reviewThreads: {
            nodes: threads.map((thread) => ({
              id: thread.id,
              isResolved: false,
              line: thread.line,
              startLine: thread.startLine ?? null,
              originalLine: thread.originalLine,
              originalStartLine: thread.originalStartLine ?? null,
              diffSide: thread.diffSide,
              rootHunk: null,
              comments: {
                nodes: [
                  {
                    id: `C_${thread.id}`,
                    databaseId: thread.databaseId,
                    author: { login: 'reviewer', avatarUrl: 'https://example.invalid/a.png' },
                    body: `comment ${thread.id}`,
                    createdAt: '2026-12-07T10:00:00Z',
                    url: 'https://example.invalid/c',
                    path: 'app.ts'
                  }
                ],
                pageInfo: { hasNextPage: false, endCursor: null }
              }
            })),
            pageInfo: { hasNextPage: false, endCursor: null }
          }
        }
      }
    }
  })
}

describe('parsePRConversationResponse review threads', () => {
  it('keeps the diff side of each thread', async () => {
    const { reviewComments } = await parsePRConversationResponse(
      envelope([
        { id: 'left', databaseId: 1, line: 10, originalLine: 10, diffSide: 'LEFT' },
        { id: 'right', databaseId: 2, line: 12, originalLine: 12, diffSide: 'RIGHT' },
        {
          id: 'left-range',
          databaseId: 3,
          line: 20,
          startLine: 18,
          originalLine: 20,
          originalStartLine: 18,
          diffSide: 'LEFT'
        },
        { id: 'outdated', databaseId: 4, line: null, originalLine: 7, diffSide: 'LEFT' },
        { id: 'no-side', databaseId: 5, line: 3, originalLine: 3, diffSide: null }
      ])
    )

    expect(
      reviewComments.map(({ id, line, startLine, isOutdated, diffSide }) => ({
        id,
        line,
        startLine,
        isOutdated,
        diffSide
      }))
    ).toEqual([
      { id: 1, line: 10, startLine: undefined, isOutdated: false, diffSide: 'LEFT' },
      { id: 2, line: 12, startLine: undefined, isOutdated: false, diffSide: 'RIGHT' },
      { id: 3, line: 20, startLine: 18, isOutdated: false, diffSide: 'LEFT' },
      { id: 4, line: 7, startLine: undefined, isOutdated: true, diffSide: 'LEFT' },
      { id: 5, line: 3, startLine: undefined, isOutdated: false, diffSide: undefined }
    ])
  })
})
