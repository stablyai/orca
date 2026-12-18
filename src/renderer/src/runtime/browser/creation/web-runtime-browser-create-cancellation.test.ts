import { afterEach, expect, it } from 'vitest'
import {
  clearWebRuntimeBrowserCreate,
  hasWebRuntimeBrowserCreateUserClose,
  recordWebRuntimeBrowserCreateUserClose,
  registerWebRuntimeBrowserCreate
} from './web-runtime-browser-create-cancellation'
import type { WebRuntimeBrowserCreateCancellationKey } from './web-runtime-browser-create-cancellation'

const key: WebRuntimeBrowserCreateCancellationKey = {
  environmentId: 'env-1',
  worktreeId: 'wt-1',
  remotePageId: 'page-1'
}
const otherPageIds: WebRuntimeBrowserCreateCancellationKey[] = [
  { ...key, remotePageId: 'page-2' },
  { ...key, environmentId: 'env-2' },
  { ...key, worktreeId: 'wt-2' }
]

afterEach(() => {
  clearWebRuntimeBrowserCreate([key, ...otherPageIds])
})

it('records an explicit close only for the tracked create', () => {
  registerWebRuntimeBrowserCreate(key)
  expect(hasWebRuntimeBrowserCreateUserClose([key])).toBe(false)
  expect(recordWebRuntimeBrowserCreateUserClose(key)).toBe(true)
  expect(hasWebRuntimeBrowserCreateUserClose([key])).toBe(true)
})

it('binds a close to its own page, environment, and worktree', () => {
  registerWebRuntimeBrowserCreate(key)
  for (const other of otherPageIds) {
    registerWebRuntimeBrowserCreate(other)
    expect(recordWebRuntimeBrowserCreateUserClose(other)).toBe(true)
    expect(hasWebRuntimeBrowserCreateUserClose([key])).toBe(false)
    expect(hasWebRuntimeBrowserCreateUserClose([other])).toBe(true)
    clearWebRuntimeBrowserCreate([other])
  }
})

it("matches any of a create's page ids", () => {
  const created: WebRuntimeBrowserCreateCancellationKey = { ...key, remotePageId: 'page-host' }
  registerWebRuntimeBrowserCreate(key)
  registerWebRuntimeBrowserCreate(created)
  recordWebRuntimeBrowserCreateUserClose(created)
  expect(hasWebRuntimeBrowserCreateUserClose([key, created])).toBe(true)
  clearWebRuntimeBrowserCreate([created])
})

it('keeps a recorded close when the created page id registers afterwards', () => {
  registerWebRuntimeBrowserCreate(key)
  recordWebRuntimeBrowserCreateUserClose(key)
  registerWebRuntimeBrowserCreate(key)
  expect(hasWebRuntimeBrowserCreateUserClose([key])).toBe(true)
})

it('leaves no state for untracked closes or after a create settles', () => {
  expect(recordWebRuntimeBrowserCreateUserClose(key)).toBe(false)
  expect(hasWebRuntimeBrowserCreateUserClose([key])).toBe(false)
  registerWebRuntimeBrowserCreate(key)
  recordWebRuntimeBrowserCreateUserClose(key)
  clearWebRuntimeBrowserCreate([key])
  expect(hasWebRuntimeBrowserCreateUserClose([key])).toBe(false)
  expect(recordWebRuntimeBrowserCreateUserClose(key)).toBe(false)
})
