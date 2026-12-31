// Guards STA-28355 (#68767): managed Codex updates and cross-workspace freshness checks must not
// spawn per-workspace `--version` subprocesses on the first send path.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  installedManagedAgentCommand,
  rememberManagedAgentRelease
} from '../../../managed-agent-cli/managed-agent-cli-registry'
import { CodexCliFreshnessTracker } from './codex-launched-cli-freshness'

const WORKSPACES = 20
const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  rememberManagedAgentRelease('codex', null)
  await Promise.all(cleanups.splice(0).map((fn) => fn()))
})

const ua = (version: string) => ({ userAgent: `orca_desktop/${version} (Linux; x86_64)` })

function fakeNativeBinary(payload: string): Buffer {
  const magic =
    process.platform === 'win32'
      ? Buffer.from([0x4d, 0x5a, 0x00, 0x00])
      : process.platform === 'darwin'
        ? Buffer.from([0xcf, 0xfa, 0xed, 0xfe])
        : Buffer.from([0x7f, 0x45, 0x4c, 0x46])
  return Buffer.concat([magic, Buffer.from(payload)])
}

async function makeWorkspaceFleet(prefix: string) {
  const root = await mkdtemp(join(tmpdir(), prefix))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const workspaces = await Promise.all(
    Array.from({ length: WORKSPACES }, async (_, i) => {
      const ws = join(root, `ws-${i}`)
      await mkdir(ws, { recursive: true })
      return ws
    })
  )
  return { root, workspaces }
}

describe('CodexCliFreshnessTracker send-path probe contract', () => {
  it('spawns 0 --version probes across 20 workspaces after a managed Codex update and retires all outdated chats', async () => {
    const { root, workspaces } = await makeWorkspaceFleet('orca-codex-managed-perf-')
    const exeName = process.platform === 'win32' ? 'codex.exe' : 'codex'
    const folderA = join(root, 'agent-runtimes', 'codex', '0.167.0')
    const folderB = join(root, 'agent-runtimes', 'codex', '0.177.4')
    const extDir = join(root, 'external-bin')
    const binA = join(folderA, 'bin', exeName)
    const binB = join(folderB, 'bin', exeName)
    const extBin = join(extDir, exeName)
    await Promise.all([
      mkdir(join(folderA, 'bin'), { recursive: true }),
      mkdir(join(folderB, 'bin'), { recursive: true }),
      mkdir(extDir, { recursive: true })
    ])
    await Promise.all([
      writeFile(binA, fakeNativeBinary('managed-a'), { mode: 0o755 }),
      writeFile(binB, fakeNativeBinary('managed-b'), { mode: 0o755 }),
      writeFile(extBin, fakeNativeBinary('external-a'), { mode: 0o755 })
    ])

    let clock = 10_000
    let versionProbes = 0
    const tracker = new CodexCliFreshnessTracker({
      now: () => clock,
      probeVersion: async () => {
        versionProbes += 1
        return { version: '0.167.0' }
      }
    })

    rememberManagedAgentRelease('codex', folderA)
    const sessionsOnA = await Promise.all(
      workspaces.map((cwd, i) =>
        tracker.captureLaunched(
          {
            command: installedManagedAgentCommand('codex')!,
            cwd,
            codexVersion: '0.167.0',
            env: {
              PATH: '/usr/bin',
              CODEX_HOME: join(root, `home-${i % 3}`),
              ORCA_CHAT_SCRATCH_DIR: join(root, `scratch-${i}`),
              PWD: cwd
            }
          },
          ua('0.167.0'),
          { sessionId: `managed-a-${i}` }
        )
      )
    )
    const externalSession = await tracker.captureLaunched(
      {
        command: extBin,
        cwd: workspaces[0]!,
        codexVersion: '0.167.0',
        env: { PATH: '/usr/bin', ORCA_CHAT_SCRATCH_DIR: join(root, 'scratch-ext') }
      },
      ua('0.167.0'),
      { sessionId: 'external-0' }
    )

    // Managed update publishes B while retaining A on disk.
    rememberManagedAgentRelease('codex', folderB)
    tracker.observeCatalogVersion({ command: binB, cwd: workspaces[0] }, ua('0.177.4'))
    tracker.noteManagedRuntimeChanged()

    const outdatedOnA = await Promise.all(sessionsOnA.map((s) => tracker.isOutdated(s)))
    expect(outdatedOnA).toEqual(Array(WORKSPACES).fill(true))
    expect(await tracker.isOutdated(externalSession)).toBe(false)
    expect(versionProbes).toBe(0)

    // Sessions already on B incur 0 probes even after modelNotFound recheck or another managed notice.
    const sessionsOnB = await Promise.all(
      workspaces.map((cwd, i) =>
        tracker.captureLaunched(
          {
            command: binB,
            cwd,
            codexVersion: '0.177.4',
            env: {
              PATH: '/usr/bin',
              CODEX_HOME: join(root, `home-${i % 3}`),
              ORCA_CHAT_SCRATCH_DIR: join(root, `scratch-b-${i}`),
              PWD: cwd
            }
          },
          ua('0.177.4'),
          { sessionId: `managed-b-${i}` }
        )
      )
    )
    sessionsOnB[0]!.versionRecheckDue = true
    tracker.noteManagedRuntimeChanged()
    clock += 5_000
    expect(await Promise.all(sessionsOnB.map((s) => tracker.isOutdated(s)))).toEqual(
      Array(WORKSPACES).fill(false)
    )
    expect(versionProbes).toBe(0)
  })

  it('deduplicates external --version probes across 20 workspaces and uses 0 probes when the binary changes on disk', async () => {
    const { root, workspaces } = await makeWorkspaceFleet('orca-codex-ext-perf-')
    const exeName = process.platform === 'win32' ? 'codex.exe' : 'codex'
    const extBin = join(root, 'usr-local-bin', exeName)
    await mkdir(join(root, 'usr-local-bin'), { recursive: true })
    await writeFile(extBin, fakeNativeBinary('external-0.167.0'), { mode: 0o755 })

    let clock = 20_000
    let versionProbes = 0
    const tracker = new CodexCliFreshnessTracker({
      now: () => clock,
      probeVersion: async () => {
        versionProbes += 1
        return { version: '0.167.0' }
      }
    })

    const sessions = await Promise.all(
      workspaces.map((cwd, i) =>
        tracker.captureLaunched(
          {
            command: extBin,
            cwd,
            codexVersion: '0.167.0',
            env: {
              PATH: '/usr/bin',
              CODEX_HOME: join(root, `home-${i % 4}`),
              ORCA_CHAT_SCRATCH_DIR: join(root, `scratch-${i}`),
              PWD: cwd
            }
          },
          ua('0.167.0'),
          { sessionId: `ext-${i}` }
        )
      )
    )

    // External update finished with unchanged binary: 1 shared probe across all 20 workspaces even
    // when sends arrive more than VERSION_CACHE_TTL_MS apart.
    tracker.noteCliUpdateFinished()
    const unchangedResults: boolean[] = []
    for (const session of sessions) {
      unchangedResults.push(await tracker.isOutdated(session))
      clock += 5_000
    }
    expect(unchangedResults).toEqual(Array(WORKSPACES).fill(false))
    expect(versionProbes).toBe(1)

    // In-place binary overwrite: all 20 workspaces detect via stamp with 0 additional --version probes.
    await writeFile(extBin, fakeNativeBinary('external-0.177.4 upgraded binary payload'), {
      mode: 0o755
    })
    clock += 1_000
    expect(await Promise.all(sessions.map((s) => tracker.isOutdated(s)))).toEqual(
      Array(WORKSPACES).fill(true)
    )
    expect(versionProbes).toBe(1)
  })
})
