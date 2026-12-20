import { describe, expect, it, vi } from 'vitest'
import { registerEngineSession } from '../../resources/plugins/launch/quibo.quibo-factory/worker/engine-session.mjs'

describe('quibo-factory watch across organisations', () => {
  // Card ids repeat across organisations, so a stale click must not reach the new one.
  it.each([
    ['before the click reaches the worker', 'org-b'],
    ['while the run is being looked up', 'org-a']
  ])('opens nothing after a switch %s', async (_, atStart) => {
    let current = atStart
    const host = vi.fn(async () => {
      current = 'org-b'
      return {
        workspaces: [
          { id: 'w', repoId: 'r', hostId: 'ssh:mini', path: '/x/T-1', branch: 'quibo/ticket-1-u' }
        ],
        terminalId: 't'
      }
    })
    const client = {
      tickets: { list: async () => [{ id: 'u', projectId: 'p', number: 1 }] },
      members: { projects: async () => [{ id: 'p', key: 'T', name: 'x' }] }
    }
    let open
    registerEngineSession(
      { panels: { handle: (_name, handler) => (open = handler) }, host: { call: host } },
      { client: async () => client, organisation: async () => current }
    )
    expect(await open({ ticketId: 'T-1', organisation: 'org-a' })).toEqual({
      ok: false,
      error: 'The organisation changed. Refresh and try again.'
    })
    expect(host).not.toHaveBeenCalledWith('terminal.create', expect.anything())
  })
})
