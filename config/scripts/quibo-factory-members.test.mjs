import { describe, expect, it } from 'vitest'
import { registerMembers } from '../../resources/plugins/launch/quibo.quibo-factory/worker/engine-members.mjs'

function setup(client) {
  const handlers = {}
  const orca = {
    panels: { handle: (name, handler) => (handlers[name] = handler) },
    settings: { get: async () => undefined },
    storage: { get: async () => undefined }
  }
  const engine = { consistent: (read) => read(), client: async () => client }
  registerMembers(orca, engine)
  return () => handlers.members(null)
}

describe('quibo-factory members panel data', () => {
  it('reports an empty view with no error when no engine is configured', async () => {
    const data = await setup(null)()

    expect(data).toEqual({ organisation: null, members: [], error: null })
  })

  it('lists the members the connected engine returns', async () => {
    const members = [{ id: 'm-1', name: 'Alex Example', role: 'owner' }]
    const data = await setup({ members: { list: async () => members } })()

    expect(data).toMatchObject({ members, error: null })
  })

  it('answers with an error instead of failing when the engine call fails', async () => {
    const data = await setup({
      members: {
        list: async () => {
          throw new Error('socket hang up')
        }
      }
    })()

    expect(data).toEqual({ organisation: null, members: [], error: 'Cannot reach the engine' })
  })
})
