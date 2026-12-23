import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  applyTerminalOpenRelayEnv,
  prepareTerminalOpenRelayShimDir,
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

// An Orca started from another Orca's terminal: each shim skips itself, so two on PATH ran each other forever.
describe.skipIf(process.platform === 'win32')('terminal open relay beside another Orca', () => {
  it('drops the inherited shim from PATH, with or without a phone paired here', () => {
    const inherited = '/other-orca/terminal-open-relay'
    const unpaired: Record<string, string> = { PATH: `${inherited}:/usr/bin` }
    applyTerminalOpenRelayEnv(unpaired, { terminalOpenRelayDir: null, inheritedEnv: {} }, '/cli')
    expect(unpaired.PATH).toBe('/usr/bin')

    const own = join(userData, 'terminal-open-relay')
    const paired: Record<string, string> = { PATH: `${inherited}:/usr/bin` }
    applyTerminalOpenRelayEnv(paired, { terminalOpenRelayDir: own, inheritedEnv: {} }, '/cli')
    expect(paired.PATH).toBe(`${own}:/usr/bin`)
  })

  it('runs the real command when a login profile puts both shims back', async () => {
    const shims = await Promise.all(
      ['one', 'two'].map((profile) =>
        prepareTerminalOpenRelayShimDir(join(userData, profile), 'darwin')
      )
    )
    const real = join(userData, 'bin')
    await mkdir(real)
    await writeFile(join(real, 'open'), '#!/bin/sh\necho "real $1"\n')
    await chmod(join(real, 'open'), 0o755)
    const { stdout } = await promisify(execFile)(join(shims[0]!, 'open'), ['a.png'], {
      env: { PATH: [...shims, real, '/usr/bin', '/bin'].join(':') },
      timeout: 5_000
    })
    expect(stdout).toBe('real a.png\n')
  })
})
