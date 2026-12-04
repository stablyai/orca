import { afterEach, expect, it, vi } from 'vitest'
import { acceptKiloStatusLaunch } from '../../../daemon/protocol/daemon-create-or-attach-result'
import { getKiloStatusPluginSource } from './kilo-status-plugin-env'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

it('negotiates on launch without replacing the caller config for unsupported owners', () => {
  const env: Record<string, string> = {
    ORCA_AGENT_LAUNCH_TOKEN: 'launch',
    ORCA_PANE_KEY: 'pane',
    KILO_CONFIG_CONTENT: '{"permission":{"edit":"ask"}}',
    ORCA_KILO_STATUS_CONFIG: '{"plugin":["file:///status.mjs"]}'
  }
  acceptKiloStatusLaunch(env, undefined)
  expect(env.KILO_CONFIG_CONTENT).toBe('{"permission":{"edit":"ask"}}')
  expect(env.ORCA_KILO_STATUS).toBeUndefined()
  acceptKiloStatusLaunch(env, '{"plugin":["file:///status.mjs"]}')
  expect(env.ORCA_KILO_STATUS).toBe('launch')
  expect(env.KILO_CONFIG_CONTENT).toBe('{"plugin":["file:///status.mjs"]}')
})

it('holds permission across repeated busy events and settles the owning session on idle', async () => {
  vi.stubEnv('ORCA_KILO_STATUS', 'launch')
  vi.stubEnv('ORCA_AGENT_LAUNCH_TOKEN', 'launch')
  vi.stubEnv('ORCA_PANE_KEY', 'pane')
  vi.stubEnv('ORCA_AGENT_HOOK_ENDPOINT', '')
  vi.stubEnv('ORCA_AGENT_HOOK_PORT', '19304')
  vi.stubEnv('ORCA_AGENT_HOOK_TOKEN', 'test')
  const posts: unknown[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    posts.push(JSON.parse(String(init?.body)))
    return new Response(null, { status: 200 })
  })
  const url = `data:text/javascript;base64,${Buffer.from(getKiloStatusPluginSource()).toString('base64')}`
  const { default: plugin } = await import(/* @vite-ignore */ url)
  const { config, event } = plugin.server({ client: { session: {} } })
  await config()
  await event({ event: { type: 'session.created', properties: { info: { id: 'ses_owner' } } } })
  const status = (type: string) =>
    event({
      event: { type: 'session.status', properties: { sessionID: 'ses_owner', status: { type } } }
    })
  await status('busy')
  await event({
    event: {
      type: 'permission.asked',
      properties: { sessionID: 'ses_owner', id: 'per_owner' }
    }
  })
  await status('busy')
  await status('idle')
  expect(posts).toMatchObject(
    ['SessionStart', 'SessionBusy', 'PermissionRequest', 'SessionIdle'].map((hook_event_name) => ({
      paneKey: 'pane',
      launchToken: 'launch',
      payload: {
        hook_event_name,
        ...(hook_event_name === 'SessionStart' ? {} : { sessionID: 'ses_owner' })
      }
    }))
  )
})
