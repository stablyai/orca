import { describe, expect, it } from 'vitest'
import { parseActivityMirrorUpdate } from '#shared/window-ownership/activity-window-mirror'
import { ActivityMirrorRows } from './activity-mirror-rows'

const paneKey = 'tab-1:11111111-1111-4111-8111-111111111111'

describe('ActivityMirrorRows', () => {
  it('lists a gone window again only after a new full snapshot', () => {
    const rows = new ActivityMirrorRows()
    rows.apply({ windowKey: 'w2', full: true, changes: [['tabsByWorktree', 'wt', [{ id: 'a' }]]] })

    expect([...(rows.drop('w2').get('tabsByWorktree') ?? [])]).toEqual(['wt'])
    rows.apply({ windowKey: 'w2', full: false, changes: [['tabsByWorktree', 'wt', [{ id: 'b' }]]] })
    expect(rows.value('tabsByWorktree', 'wt')).toBeUndefined()

    rows.apply({ windowKey: 'w2', full: true, changes: [['tabsByWorktree', 'wt', [{ id: 'c' }]]] })
    expect(rows.value('tabsByWorktree', 'wt')).toEqual([{ id: 'c' }])
  })

  it('takes a status from the window holding its tab, also after the tab moves', () => {
    const rows = new ActivityMirrorRows()
    rows.apply({ windowKey: 'main', full: true, changes: [['heldStatuses', paneKey, 'main-held']] })
    rows.apply({ windowKey: 'w2', full: true, changes: [['sharedStatuses', paneKey, 'w2-copy']] })
    expect(rows.status(paneKey)).toBe('main-held')

    rows.apply({ windowKey: 'main', full: false, changes: [['heldStatuses', paneKey, null]] })
    rows.apply({
      windowKey: 'w2',
      full: false,
      changes: [
        ['sharedStatuses', paneKey, null],
        ['heldStatuses', paneKey, 'w2-held']
      ]
    })
    expect(rows.status(paneKey)).toBe('w2-held')
  })
})

describe('parseActivityMirrorUpdate', () => {
  it('refuses keys that would reach a record prototype', () => {
    expect(
      parseActivityMirrorUpdate({ full: true, changes: [['ptyIdsByTabId', '__proto__', {}]] })
    ).toBeNull()
  })
})
