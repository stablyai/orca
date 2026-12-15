import { mkdtempSync, rmSync } from 'node:fs'
import type * as os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (actual) => ({
  ...(await actual<typeof os>()),
  homedir: () => home.dir
}))

const { saveGoogleAccount } = await import('./google-credential-store')
const { googleApi } = await import('./google-api-client')
const { openComments } = await import('./google-docs-comments')
const { listDriveRevisions, replyToDriveComment, resolveDriveComment } =
  await import('./google-drive-collaboration')

const NOW = 1_800_000_000_000
const EMAIL = 'writer@example.com'
const ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz'
const KEY = '0-AbC_dEf-123'

beforeEach(async () => {
  home.dir = mkdtempSync(join(tmpdir(), 'google-drive-collaboration-'))
  await saveGoogleAccount({
    email: EMAIL,
    client: { clientId: 'id', clientSecret: 'secret' },
    refreshToken: 'refresh',
    accessToken: 'access',
    expiresAt: NOW + 3_600_000,
    grantedScopes: [],
    status: 'connected',
    services: [],
    connectedAt: NOW
  })
})

afterEach(() => rmSync(home.dir, { recursive: true, force: true }))

// The wire contract matters: replying must preserve the thread id, Unicode content and resource key.
it('reads a comment id and posts a JSON reply to that exact thread', async () => {
  let posted: unknown
  const api = await googleApi(EMAIL, {
    now: () => NOW,
    http: async (input, init) => {
      const url = new URL(String(input))
      if (init?.method === 'GET' && url.pathname.endsWith('/comments')) {
        return Response.json({
          comments: [
            {
              ...(url.searchParams.get('fields')?.includes('comments(id,')
                ? { id: 'AAA+BBB' }
                : {}),
              content: 'Please update the chart.',
              author: { displayName: 'Reviewer' }
            }
          ]
        })
      }
      const headers = new Headers(init?.headers)
      posted = {
        method: init?.method,
        path: url.pathname,
        fields: url.searchParams.get('fields'),
        contentType: headers.get('content-type'),
        resourceKey: headers.get('x-goog-drive-resource-keys'),
        body: JSON.parse(String(init?.body))
      }
      return Response.json({ id: 'reply-7' })
    }
  })
  const { comments } = await openComments(api, ID)
  expect(comments[0]?.id).toBe('AAA+BBB')
  const result = await replyToDriveComment(api, {
    ref: `https://docs.google.com/document/d/${ID}/edit?resourcekey=${KEY}`,
    commentId: comments[0]?.id ?? '',
    text: 'Updated “Q4” — 完成.\nThe chart is ready.'
  })
  expect(posted).toEqual({
    method: 'POST',
    path: '/drive/v3/files/1AbCdEfGhIjKlMnOpQrStUvWxYz/comments/AAA%2BBBB/replies',
    fields: 'id',
    contentType: 'application/json',
    resourceKey: '1AbCdEfGhIjKlMnOpQrStUvWxYz/0-AbC_dEf-123',
    body: { content: 'Updated “Q4” — 完成.\nThe chart is ready.' }
  })
  expect(result).toEqual({
    account: EMAIL,
    fileId: ID,
    commentId: 'AAA+BBB',
    replyId: 'reply-7',
    done: 'Replied'
  })
})

it('resolves through a reply action and retains caller attribution', async () => {
  let posted: unknown
  const api = await googleApi(EMAIL, {
    now: () => NOW,
    http: async (input, init) => {
      const url = new URL(String(input))
      posted = {
        method: init?.method,
        path: url.pathname,
        fields: url.searchParams.get('fields'),
        resourceKey: new Headers(init?.headers).get('x-goog-drive-resource-keys'),
        body: JSON.parse(String(init?.body))
      }
      return Response.json({ id: 'resolution-8', action: 'resolve' })
    }
  })
  const result = await resolveDriveComment(api, {
    ref: `https://drive.google.com/file/d/${ID}/view?resourcekey=${KEY}`,
    commentId: 'AAA+BBB',
    askedBy: 'asked by Sam via Atlas'
  })
  expect(posted).toEqual({
    method: 'POST',
    path: '/drive/v3/files/1AbCdEfGhIjKlMnOpQrStUvWxYz/comments/AAA%2BBBB/replies',
    fields: 'id,action',
    resourceKey: '1AbCdEfGhIjKlMnOpQrStUvWxYz/0-AbC_dEf-123',
    body: { action: 'resolve', content: 'asked by Sam via Atlas' }
  })
  expect(result).toEqual({
    account: EMAIL,
    fileId: ID,
    commentId: 'AAA+BBB',
    replyId: 'resolution-8',
    done: 'Resolved'
  })
})

it('round-trips an empty revision page cursor, resource key and full-precision byte sizes', async () => {
  const requests: unknown[] = []
  const api = await googleApi(EMAIL, {
    now: () => NOW,
    http: async (input, init) => {
      const url = new URL(String(input))
      const page = url.searchParams.get('pageToken')
      requests.push({
        method: init?.method,
        path: url.pathname,
        page,
        pageSize: url.searchParams.get('pageSize'),
        resourceKey: new Headers(init?.headers).get('x-goog-drive-resource-keys')
      })
      return Response.json(
        page === 'next+/== cursor'
          ? {
              revisions: [
                {
                  id: '008',
                  mimeType: 'application/octet-stream',
                  modifiedTime: '2026-12-01T00:00:00Z',
                  originalFilename: 'Archive – 完成.bin',
                  size: '9007199254740993',
                  lastModifyingUser: { displayName: 'Sam' },
                  keepForever: false
                },
                { id: '009' }
              ]
            }
          : { nextPageToken: 'next+/== cursor' }
      )
    }
  })
  const first = await listDriveRevisions(api, {
    ref: `https://drive.google.com/file/d/${ID}/view?resourcekey=${KEY}`,
    limit: 2
  })
  expect(first.revisions).toEqual([])
  expect(first.nextPageToken).toBe('next+/== cursor')
  const next = await listDriveRevisions(api, {
    ref: first.ref,
    pageToken: first.nextPageToken,
    limit: 2
  })
  expect(requests).toEqual([
    {
      method: 'GET',
      path: '/drive/v3/files/1AbCdEfGhIjKlMnOpQrStUvWxYz/revisions',
      page: null,
      pageSize: '2',
      resourceKey: '1AbCdEfGhIjKlMnOpQrStUvWxYz/0-AbC_dEf-123'
    },
    {
      method: 'GET',
      path: '/drive/v3/files/1AbCdEfGhIjKlMnOpQrStUvWxYz/revisions',
      page: 'next+/== cursor',
      pageSize: '2',
      resourceKey: '1AbCdEfGhIjKlMnOpQrStUvWxYz/0-AbC_dEf-123'
    }
  ])
  expect(next).toEqual({
    account: EMAIL,
    fileId: ID,
    ref: `https://drive.google.com/file/d/${ID}/view?resourcekey=${KEY}`,
    revisions: [
      {
        id: '008',
        mimeType: 'application/octet-stream',
        modifiedAt: 1_796_083_200_000,
        originalFilename: 'Archive – 完成.bin',
        size: '9007199254740993',
        modifiedBy: 'Sam',
        keepForever: false
      },
      { id: '009' }
    ]
  })
})
