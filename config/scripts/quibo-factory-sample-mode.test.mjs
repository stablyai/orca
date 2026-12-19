import { describe, expect, it } from 'vitest'
import { registerCompose } from '../../resources/plugins/launch/quibo.quibo-factory/worker/compose.mjs'
import { registerSampleMode } from '../../resources/plugins/launch/quibo.quibo-factory/worker/sample-mode.mjs'

describe('quibo-factory sample mode', () => {
  it('refuses to send before the MCP hub is read, also right after being turned off', async () => {
    const handlers = {}
    const read = []
    const settings = { sampleData: true, hubFolder: '/nonexistent-hub' }
    const orca = {
      panels: { handle: (name, handler) => (handlers[name] = handler) },
      settings: {
        get: async (key) => (read.push(key), settings[key]),
        set: async (key, value) => void (settings[key] = value)
      }
    }
    registerCompose(orca)
    registerSampleMode(orca)

    const refused = 'Sample data: nothing is sent. Turn it off and refresh the Inbox.'
    expect(await handlers.send({ to: 'architect', text: 'hi' })).toEqual({ error: refused })
    expect(await handlers.reply({ id: 7, text: 'hi' })).toEqual({ error: refused })
    expect(read).not.toContain('hubFolder')

    await handlers['sample-data']({ on: false })
    expect(await handlers.reply({ id: -1, text: 'hi' })).toEqual({
      error: 'This is a sample message. Refresh the Inbox.'
    })
    expect(read).not.toContain('hubFolder')
  })
})
