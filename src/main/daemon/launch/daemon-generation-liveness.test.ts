import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as processIdentityQuery from '../endpoint/identity/daemon-process-identity-query'
import * as readyIdentity from '../endpoint/identity/daemon-ready-identity'
import * as systemBoot from '../../system/system-boot'
import { listLiveDaemonGenerations } from './daemon-generation-liveness'
import { getDaemonPidPath, getDaemonSocketPath, getDaemonTokenPath } from './daemon-spawner'

let runtimeDir: string
beforeEach(() => {
  runtimeDir = mkdtempSync(join(tmpdir(), 'orca-gen-'))
})
afterEach(() => {
  rmSync(runtimeDir, { recursive: true, force: true })
})

// #73296: WSL2 btime drift must not make a healthy daemon unverifiable to the update preflight.
it.skipIf(process.platform === 'win32')(
  'lists a daemon whose recorded boot_id and start ticks match despite a drifted start time',
  async () => {
    const pid = 2_147_483_647
    const startedAtMs = 1_797_569_329_307
    writeFileSync(
      getDaemonPidPath(runtimeDir, 74),
      JSON.stringify({
        pid,
        startedAtMs,
        entryPath: '/opt/orca/daemon-entry.js',
        linuxStartTicks: '45466592',
        bootId: 'boot-a'
      })
    )
    using _kill = vi.spyOn(process, 'kill').mockReturnValue(true)
    using _boot = vi.spyOn(systemBoot, 'readSystemBootId').mockResolvedValue('boot-a')
    using _ps = vi.spyOn(processIdentityQuery, 'getPsProcessIdentityAsync').mockResolvedValue({
      commandLine: `node /opt/orca/daemon-entry.js --socket ${getDaemonSocketPath(runtimeDir, 74)} --token ${getDaemonTokenPath(runtimeDir, 74)}`,
      startedAtMs: startedAtMs + 20 * 60_000
    })
    using _incarnation = vi
      .spyOn(readyIdentity, 'readDaemonProcessIncarnation')
      .mockResolvedValue({ linuxStartTicks: '45466592', bootId: 'boot-a' })

    expect(await listLiveDaemonGenerations(runtimeDir)).toEqual([
      { protocolVersion: 74, entryPath: '/opt/orca/daemon-entry.js' }
    ])
  }
)
