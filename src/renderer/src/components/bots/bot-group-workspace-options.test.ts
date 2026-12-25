import { expect, it } from 'vitest'
import { distinguish, confirmed, workspaceNameParts } from './bot-group-workspace-options'
const west = { id: 'one', hostId: 'a', name: 'Atlas', device: 'Demo Mac', path: '/West/Leaf/Atlas' }
const east = { ...west, id: 'two', path: '/East/Leaf/Atlas' }
it('keeps the shortest distinguishing hint, device and long name ending', () => {
  expect(distinguish([west, east])[0]).toMatchObject({
    hint: 'West',
    label: 'West/Leaf',
    ambiguous: false
  })
  expect(distinguish([west, { ...east, hostId: 'b', device: 'Office' }])[1].hint).toBe('Office')
  expect(distinguish([west, { ...west, id: 'copy' }]).every((item) => item.ambiguous)).toBe(true)
  expect(workspaceNameParts('International botanical collection - Atlas')[1]).toBe(' Atlas')
})
it('does not accept a conflicting, stale or cross-device readback', () => {
  const current = { revision: 2, target: west, folders: [west, east] }
  expect(confirmed(current, west, 1, 2)).toBe(true)
  expect(confirmed(current, east, 1, 2)).toBe(false)
  expect(confirmed(current, west, 0, 2)).toBe(false)
  expect(confirmed(current, { ...west, hostId: 'b' }, 1, 2)).toBe(false)
  expect(confirmed({ ...current, target: null }, null, 1, 2)).toBe(true)
})

it('disambiguates the displayed result across both devices even with identical leaves', () => {
  const rows = distinguish([
    west,
    east,
    { ...west, hostId: 'b', device: 'Office' },
    { ...east, hostId: 'b', device: 'Office' }
  ])
  expect(new Set(rows.map((r) => r.hint)).size).toBe(4)
  expect(rows[0].hint).toContain('Demo Mac')
  expect(rows[0].hint).toContain('West')
})
it('retains distinct names with identical abbreviations but rejects duplicate identities', () => {
  const label = (insert: string) => `Long botanical project ${insert} Archive`
  expect(
    distinguish([
      { ...west, name: label('ABC') },
      { ...west, id: 'copy', name: label('BCD') }
    ]).map((r) => [r.displayName, r.ambiguous])
  ).toEqual([
    [label('ABC'), false],
    [label('BCD'), false]
  ])
  expect(distinguish([west, { ...east, id: west.id }]).every((r) => r.ambiguous)).toBe(true)
})
