// A reconnect kills the daemon's terminals whose workspace is gone; a teammate's terminal is filed
// under their own workspace in a Home, and lives while that Home does.
import { expect, it } from 'vitest'
import { DaemonPtyAdapter } from './daemon-pty-adapter'

it('keeps a teammate’s terminal across a reconnect while its Home exists, and kills a gone one’s', async () => {
  const own = 'person:f-1:bot-1:usr_mate@@serve-1'
  const gone = 'person:f-gone:bot-1:usr_mate@@serve-2'
  const owners = 'folder:f-1@@serve-3'
  const adapter = new DaemonPtyAdapter({ socketPath: '/nonexistent', tokenPath: '/nonexistent' })
  const killed: string[] = []
  Object.assign(adapter, {
    ensureConnected: async () => {},
    adoptLiveSession: async () => {},
    client: {
      request: async (method: string, params?: { sessionId: string }) => {
        if (method === 'listSessions') {
          return {
            sessions: [own, gone, owners].map((sessionId) => ({ sessionId, isAlive: true }))
          }
        }
        killed.push(params!.sessionId)
        return {}
      }
    }
  })

  expect(await adapter.reconcileOnStartup(new Set(['folder:f-1']))).toEqual({
    alive: [own, owners],
    killed: [gone]
  })
  expect(killed).toEqual([gone])
})
