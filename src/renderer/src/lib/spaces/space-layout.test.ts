import { describe, expect, it } from 'vitest'
import {
  EMPTY_SPACE_LAYOUT,
  moveProjects,
  putSpace,
  readSpaceLayout,
  removeSpace,
  spaceIdOfProject
} from './space-layout'

const work = moveProjects(
  putSpace(EMPTY_SPACE_LAYOUT, { id: 'work', name: 'Work' }),
  ['api'],
  'work'
)

// Each case guards against losing the user's saved Spaces.
describe('space layout', () => {
  it('returns the projects of a removed Space to the default one', () => {
    expect(spaceIdOfProject(removeSpace(work, 'work'), 'api')).toBe('default')
  })

  it('keeps a project in exactly one Space when it moves', () => {
    const moved = moveProjects(putSpace(work, { id: 'home', name: 'Home' }), ['api'], 'home')
    expect(moved.spaces.map((space) => space.projectIds)).toEqual([[], [], ['api']])
  })

  it('leaves a project where it is when the target Space is gone', () => {
    expect(moveProjects(work, ['api'], 'gone')).toBe(work)
  })

  it('keeps the projects of a renamed Space through a save and reload', () => {
    const renamed = putSpace(work, { id: 'work', name: 'Office' })
    expect(readSpaceLayout(JSON.stringify(renamed)).spaces[1]).toEqual({
      id: 'work',
      name: 'Office',
      projectIds: ['api']
    })
  })

  it.each([
    ['{', 'JSON'],
    ['[]', 'Unreadable Spaces layout'],
    ['{"spaces":[]}', 'Missing default Space'],
    ['{"spaces":[{"id":"default","name":""}]}', 'Unreadable Space']
  ])('refuses a damaged layout instead of reading it as empty: %s', (raw, error) => {
    expect(() => readSpaceLayout(raw)).toThrow(error)
  })
})
