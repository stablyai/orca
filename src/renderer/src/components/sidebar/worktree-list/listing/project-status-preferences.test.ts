import { afterEach, expect, it, vi } from 'vitest'
import {
  forgetRemovedStatuses,
  parseProjectStatusPreferences,
  readProjectStatusPreferences,
  setProjectStatusVisibility
} from './project-status-preferences'

afterEach(() => {
  vi.unstubAllGlobals()
})

it('recovers valid project filters when a neighboring persisted entry is corrupt', () => {
  const saved = '{"project:a":["todo",null,"todo",4],"project:b":"completed","repo:c":["QA"]}'
  expect(parseProjectStatusPreferences(saved)).toEqual(
    new Map([
      ['project:a', new Set(['todo'])],
      ['repo:c', new Set(['QA'])]
    ])
  )
  expect(parseProjectStatusPreferences('{"project:a":')).toEqual(new Map())
})

it('reads another window’s changes between shortcut calculations without a subscriber', () => {
  let stored: string | null = null
  vi.stubGlobal('localStorage', { getItem: () => stored })
  expect(readProjectStatusPreferences().size).toBe(0)
  stored = '{"project:a":["completed"]}'
  expect(readProjectStatusPreferences().get('project:a')).toEqual(new Set(['completed']))
  stored = null
  expect(readProjectStatusPreferences().size).toBe(0)
})

function stubPreferences(initial: string | null) {
  const storage = {
    value: initial,
    getItem: () => storage.value,
    setItem: (_key: string, value: string) => {
      storage.value = value
    },
    removeItem: () => {
      storage.value = null
    }
  }
  vi.stubGlobal('localStorage', storage)
  return storage
}

it('preserves another window’s changes when toggling, deleting a status and resetting one project', () => {
  const storage = stubPreferences(null)
  setProjectStatusVisibility('project:a', { id: 'todo', visible: false })
  storage.value = '{"project:a":["todo","qa"],"project:b":["qa","completed"]}'
  setProjectStatusVisibility('project:a', { id: 'todo', visible: true })
  expect(readProjectStatusPreferences()).toEqual(
    new Map([
      ['project:a', new Set(['qa'])],
      ['project:b', new Set(['qa', 'completed'])]
    ])
  )
  const todo = { id: 'todo', label: 'Todo' }
  forgetRemovedStatuses(
    { workspaceStatuses: [todo, { id: 'qa', label: 'QA' }], hostWorkspaceStatuses: {} },
    { workspaceStatuses: [todo], hostWorkspaceStatuses: {} }
  )
  expect(readProjectStatusPreferences()).toEqual(new Map([['project:b', new Set(['completed'])]]))
  setProjectStatusVisibility('project:a', { id: 'qa', visible: false })
  setProjectStatusVisibility('project:b')
  expect(readProjectStatusPreferences()).toEqual(new Map([['project:a', new Set(['qa'])]]))
})

it('keeps hidden statuses across a host cache reset but forgets confirmed column removals', () => {
  stubPreferences('{"repo:a":["qa","shared"],"repo:b":["qa"]}')
  const qa = { id: 'qa', label: 'QA' }
  const shared = { id: 'shared', label: 'Shared' }
  const workspaceStatuses = [shared]
  const paired = { workspaceStatuses, hostWorkspaceStatuses: { peer: [qa, shared] } }
  forgetRemovedStatuses(paired, { workspaceStatuses, hostWorkspaceStatuses: {} })
  forgetRemovedStatuses(paired, { workspaceStatuses, hostWorkspaceStatuses: { peer: [] } })
  expect(readProjectStatusPreferences()).toEqual(
    new Map([
      ['repo:a', new Set(['qa', 'shared'])],
      ['repo:b', new Set(['qa'])]
    ])
  )
  forgetRemovedStatuses(paired, {
    workspaceStatuses,
    hostWorkspaceStatuses: { peer: [{ id: 'todo', label: 'Todo' }] }
  })
  expect(readProjectStatusPreferences()).toEqual(new Map([['repo:a', new Set(['shared'])]]))
})
