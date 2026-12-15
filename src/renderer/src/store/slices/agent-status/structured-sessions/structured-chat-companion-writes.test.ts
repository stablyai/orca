import { expect, it } from 'vitest'
import { applyStructuredChatSleptAtWrites } from './structured-chat-slept-at'
import { applyStructuredSessionLaunchDirectoryWrites } from './structured-session-launch-directories'

it('applyStructuredChatSleptAtWrites batches updates with exact immutable semantics', () => {
  const initial = { 'pane-a': 100, 'pane-b': null }

  const noop = applyStructuredChatSleptAtWrites(initial, [
    { paneKey: 'pane-a', sleptAt: 100 },
    { paneKey: 'pane-b', sleptAt: null },
    { paneKey: 'pane-missing', sleptAt: undefined }
  ])
  expect(noop).toBe(initial)

  const updated = applyStructuredChatSleptAtWrites(initial, [
    { paneKey: 'pane-a', sleptAt: undefined },
    { paneKey: 'pane-b', sleptAt: 250 },
    { paneKey: 'pane-c', sleptAt: null },
    { paneKey: 'pane-d', sleptAt: 400 },
    { paneKey: 'pane-d', sleptAt: undefined }
  ])
  expect(updated).toEqual({ 'pane-b': 250, 'pane-c': null })
  expect('pane-a' in updated).toBe(false)
  expect('pane-d' in updated).toBe(false)
  expect(initial).toEqual({ 'pane-a': 100, 'pane-b': null })
})

it('applyStructuredSessionLaunchDirectoryWrites batches sets and matching-session clears', () => {
  const initial = {
    'tab-1': { sessionId: 's1', launchDirectory: '/a' },
    'tab-2': { sessionId: 's2', launchDirectory: '/b' }
  }

  const noop = applyStructuredSessionLaunchDirectoryWrites(initial, [
    { kind: 'launch-directory', tabId: 'tab-1', sessionId: 's1', launchDirectory: '/a' },
    { kind: 'clear-launch-directory', tabId: 'tab-2', sessionId: 'wrong-session' },
    { kind: 'launch-directory', tabId: 'tab-missing', sessionId: 's3', launchDirectory: '' }
  ])
  expect(noop).toBe(initial)

  const updated = applyStructuredSessionLaunchDirectoryWrites(initial, [
    { kind: 'clear-launch-directory', tabId: 'tab-1', sessionId: 's1' },
    { kind: 'launch-directory', tabId: 'tab-2', sessionId: 's2', launchDirectory: '/b2' },
    { kind: 'launch-directory', tabId: 'tab-3', sessionId: 's3', launchDirectory: '/c' },
    { kind: 'launch-directory', tabId: 'tab-3', sessionId: 's3', launchDirectory: '' }
  ])
  expect(updated).toEqual({ 'tab-2': { sessionId: 's2', launchDirectory: '/b2' } })
  expect(initial).toEqual({
    'tab-1': { sessionId: 's1', launchDirectory: '/a' },
    'tab-2': { sessionId: 's2', launchDirectory: '/b' }
  })
})
