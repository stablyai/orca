// Codex echoes only a change of settings, so a timed-out send it never applied must not block later goals (#96149).
import { expect, it } from 'vitest'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { CodexAppliedSettings } from './codex-structured-applied-settings'

it('settles a timed-out Plan send with the next Build update, not with a model update', async () => {
  const sent: unknown[] = []
  const connection: CodexAppServerConnection = {
    pid: 1,
    closed: false,
    request: async (_method, params) => {
      sent.push(params)
      return {}
    },
    notify: () => {},
    respond: () => true,
    respondWithError: () => {},
    close: async () => true
  }
  const settings = new CodexAppliedSettings()
  settings.observe({ model: 'picked', effort: 'high', collaborationMode: { mode: 'default' } })
  // Codex may or may not have applied this one.
  settings.attempt({ model: 'other', interactionMode: 'plan' })

  expect(await settings.install(connection, 'thread', { model: 'picked' }, 1000)).toEqual({
    ok: true
  })
  expect(
    await settings.install(connection, 'thread', { interactionMode: 'default' }, 1000)
  ).toEqual({ ok: true })

  expect(sent).toEqual([
    { threadId: 'thread', model: 'picked' },
    {
      threadId: 'thread',
      collaborationMode: {
        mode: 'default',
        settings: { model: 'picked', reasoning_effort: 'high', developer_instructions: null }
      }
    }
  ])
  expect(settings.confirmedInteractionMode).toBe('default')
})
