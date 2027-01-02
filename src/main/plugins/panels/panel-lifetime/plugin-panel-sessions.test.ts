import { expect, it } from 'vitest'
import { PluginPanelSessions, type PluginPanelSessionBinding } from './plugin-panel-sessions'

const panel = (contributionId: string): PluginPanelSessionBinding => ({
  pluginKey: 'acme.board',
  surface: 'panel',
  contributionId,
  rootDir: '/plugins/board',
  manifestRevision: 'r1'
})

it('an owner that keeps opening panels gives up its own oldest session, never another owner’s', () => {
  const closed: string[] = []
  const sessions = new PluginPanelSessions((publicId) => closed.push(publicId))
  const desk = sessions.issue('window:1', panel('desk'))
  const phone = Array.from({ length: 1_100 }, (_, n) =>
    sessions.issue('runtime:phone', panel(`p${n}`))
  )

  expect(sessions.resolve('window:1', desk)?.contributionId).toBe('desk')
  expect(sessions.resolve('runtime:phone', phone[0])).toBeNull()
  expect(sessions.resolve('runtime:phone', phone[1_099])?.contributionId).toBe('p1099')
  // Each eviction is the phone's own: 1,100 opened, 64 kept.
  expect(closed).toHaveLength(1_100 - 64)
})
