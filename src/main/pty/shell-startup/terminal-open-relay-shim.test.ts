import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  applyTerminalOpenRelayEnv,
  TERMINAL_OPEN_RELAY_DIR_ENV,
  terminalOpenRelayDirFor
} from './terminal-open-relay-shim'

let userData: string

beforeEach(async () => {
  userData = await mkdtemp(join(tmpdir(), 'orca-open-relay-'))
})

afterEach(async () => {
  await rm(userData, { recursive: true, force: true })
})

function pairedWith(phone: boolean, remoteClient: boolean) {
  return {
    hasPairedRemoteClients: async (scope?: 'mobile') => (scope === 'mobile' ? phone : remoteClient)
  }
}

async function terminalEnv(runtime: ReturnType<typeof pairedWith>) {
  const env: Record<string, string> = { PATH: '/usr/bin:/bin' }
  const dir = await terminalOpenRelayDirFor(runtime, userData)
  applyTerminalOpenRelayEnv(env, { terminalOpenRelayDir: dir, inheritedEnv: {} }, '/orca/cli')
  return { dir, env }
}

// The relay runs a background process per `open`; only a paired phone can show what it reports.
describe.skipIf(process.platform === 'win32')('terminal open relay pairing gate', () => {
  it('stays off when only a desktop is paired', async () => {
    const { dir, env } = await terminalEnv(pairedWith(false, true))
    expect(dir).toBeNull()
    expect(env.PATH).toBe('/usr/bin:/bin')
    expect(env[TERMINAL_OPEN_RELAY_DIR_ENV]).toBeUndefined()
  })

  it('turns on for a phone paired on this computer', async () => {
    const { dir, env } = await terminalEnv(pairedWith(true, false))
    expect(dir).toBe(join(userData, 'terminal-open-relay'))
    expect(env.PATH).toBe(`${dir}:/usr/bin:/bin`)
    expect(env[TERMINAL_OPEN_RELAY_DIR_ENV]).toBe(dir)
  })
})
