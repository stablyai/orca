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

it('preserves another window’s changes when toggling, deleting a status and resetting one project', () => {
  let stored: string | null = null
  vi.stubGlobal('localStorage', {
    getItem: () => stored,
    setItem: (_key: string, value: string) => {
      stored = value
    },
    removeItem: () => {
      stored = null
    }
  })
  setProjectStatusVisibility('project:a', { id: 'todo', visible: false })
  stored = '{"project:a":["todo","qa"],"project:b":["qa","completed"]}'
  setProjectStatusVisibility('project:a', { id: 'todo', visible: true })
  expect(parseProjectStatusPreferences(stored)).toEqual(
    new Map([
      ['project:a', new Set(['qa'])],
      ['project:b', new Set(['qa', 'completed'])]
    ])
  )
  forgetRemovedStatuses(new Set(['qa']))
  expect(parseProjectStatusPreferences(stored)).toEqual(
    new Map([['project:b', new Set(['completed'])]])
  )
  setProjectStatusVisibility('project:a', { id: 'qa', visible: false })
  setProjectStatusVisibility('project:b')
  expect(parseProjectStatusPreferences(stored)).toEqual(new Map([['project:a', new Set(['qa'])]]))
})
