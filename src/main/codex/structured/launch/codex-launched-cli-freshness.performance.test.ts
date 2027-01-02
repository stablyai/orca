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
import {
  codexCliUpgradeRestart,
  CodexCliFreshnessTracker,
  type CodexLaunchedCli
} from './codex-launched-cli-freshness'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'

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

  it('skips probes when CLI meets runsFrom and coalesces model-mismatch probes across 20 static workspaces', async () => {
    const { root, workspaces } = await makeWorkspaceFleet('orca-codex-model-perf-')
    const exeName = process.platform === 'win32' ? 'codex.exe' : 'codex'
    const extBin = join(root, 'usr-local-bin', exeName)
    await mkdir(join(root, 'usr-local-bin'), { recursive: true })
    await writeFile(extBin, fakeNativeBinary('external-0.172.0'), { mode: 0o755 })

    let clock = 30_000
    let versionProbes = 0
    const tracker = new CodexCliFreshnessTracker({
      now: () => clock,
      probeVersion: async () => {
        versionProbes += 1
        return { version: '0.172.0' }
      }
    })
    const sessions = new Map<string, CodexSession>()
    const requiresRestart = codexCliUpgradeRestart(sessions, tracker)
    const register = (id: string, launchedCli: CodexLaunchedCli, model = 'gpt-5') => {
      const session = {
        ended: false,
        fence: 1,
        modelProvider: 'openai',
        modelProviderDefaultEndpoint: true,
        options: new Map([['model', model]]),
        launchedCli,
        connection: { markOutdated: () => {} }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: codexCliUpgradeRestart reads only these session fields.
      sessions.set(id, session as unknown as CodexSession)
    }

    const upToDate = await Promise.all(
      workspaces.map((cwd, i) =>
        tracker.captureLaunched(
          { command: extBin, cwd, codexVersion: '0.180.0', env: { PATH: '/usr/bin', PWD: cwd } },
          ua('0.180.0'),
          { sessionId: `new-${i}` }
        )
      )
    )
    upToDate.forEach((cli, i) => register(`new-${i}`, cli, 'gpt-6.3-astra'))
    const upToDateResults = await Promise.all(
      upToDate.map((_, i) => requiresRestart(`new-${i}`, 1, async () => false, 'gpt-6.3-astra'))
    )
    expect(upToDateResults).toEqual(Array(WORKSPACES).fill(false))
    expect(versionProbes).toBe(0)

    const stale = await Promise.all(
      workspaces.map((cwd, i) =>
        tracker.captureLaunched(
          { command: extBin, cwd, codexVersion: '0.172.0', env: { PATH: '/usr/bin', PWD: cwd } },
          ua('0.172.0'),
          { sessionId: `old-${i}` }
        )
      )
    )
    stale.forEach((cli, i) => register(`old-${i}`, cli))
    const staleResults = await Promise.all(
      stale.flatMap((_, i) => [
        requiresRestart(`old-${i}`, 1, async () => false, 'gpt-6.3-astra'),
        requiresRestart(`old-${i}`, 1, async () => false, 'gpt-6.3-astra')
      ])
    )
    expect(staleResults).toEqual(Array(WORKSPACES * 2).fill(false))
    expect(versionProbes).toBe(1)

    await writeFile(extBin, fakeNativeBinary('external-0.180.0 upgraded binary payload'), {
      mode: 0o755
    })
    clock += 1_000
    const upgradedResults = await Promise.all(
      stale.map((_, i) => requiresRestart(`old-${i}`, 1, async () => false, 'gpt-6.3-astra'))
    )
    expect(upgradedResults).toEqual(Array(WORKSPACES).fill(true))
    expect(versionProbes).toBe(1)
  })

  it('auto-heals cwd-sensitive shims after TTL on model override and stops stuckSameRelay thrash without breaking updatePending', async () => {
    const { root, workspaces } = await makeWorkspaceFleet('orca-codex-shim-perf-')
    const exeName = process.platform === 'win32' ? 'codex.exe' : 'codex'
    const shimDir = join(root, 'shims')
    const shimBin = join(shimDir, exeName)
    await mkdir(shimDir, { recursive: true })
    await writeFile(shimBin, '#!/bin/sh\nexec codex "$@"\n', { mode: 0o755 })

    let clock = 40_000
    let diskVersion = '0.172.0'
    let versionProbes = 0
    const tracker = new CodexCliFreshnessTracker({
      now: () => clock,
      probeVersion: async () => {
        versionProbes += 1
        return { version: diskVersion }
      }
    })
    const sessions = new Map<string, CodexSession>()
    const requiresRestart = codexCliUpgradeRestart(sessions, tracker)
    const setSession = (fence: number, launchedCli: CodexLaunchedCli, relayId: string) => {
      const session = {
        ended: false,
        fence,
        modelProvider: 'openai',
        modelProviderDefaultEndpoint: true,
        options: new Map([['model', 'gpt-5']]),
        launchedCli,
        connection: { markOutdated: () => {}, relay: { relayId } }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: codexCliUpgradeRestart reads only these session fields.
      sessions.set('shim-chat', session as unknown as CodexSession)
    }

    const firstCli = await tracker.captureLaunched(
      { command: shimBin, cwd: workspaces[0]!, codexVersion: '0.172.0', env: { PATH: '/usr/bin' } },
      ua('0.172.0'),
      { sessionId: 'shim-chat', relayId: 'relay-1' }
    )
    setSession(1, firstCli, 'relay-1')

    expect(await requiresRestart('shim-chat', 1, async () => false, 'gpt-6.3-astra')).toBe(false)
    clock += 500
    expect(await requiresRestart('shim-chat', 1, async () => false, 'gpt-6.3-astra')).toBe(false)
    expect(versionProbes).toBe(1)

    // Out-of-band shim upgrade with unchanged stamp is detected after VERSION_CACHE_TTL_MS.
    diskVersion = '0.180.0'
    clock += 2_500
    expect(await requiresRestart('shim-chat', 1, async () => false, 'gpt-6.3-astra')).toBe(true)
    expect(versionProbes).toBe(2)

    // Reattaching the exact retired relay skips model-mismatch rechecks to prevent thrash.
    const stuckCli = await tracker.captureLaunched(
      { command: shimBin, cwd: workspaces[0]!, codexVersion: '0.180.0', env: { PATH: '/usr/bin' } },
      ua('0.172.0'),
      { sessionId: 'shim-chat', reattached: true, relayId: 'relay-1' }
    )
    expect(stuckCli.stuckSameRelay).toBe(true)
    expect(stuckCli.confirmedOutdated).toBe(false)
    setSession(2, stuckCli, 'relay-1')

    clock += 5_000
    expect(await requiresRestart('shim-chat', 2, async () => false, 'gpt-6.3-astra')).toBe(false)
    expect(versionProbes).toBe(2)

    // Explicit Orca Update still triggers updatePending restart on the stuck relay.
    tracker.noteCliUpdateFinished()
    expect(await requiresRestart('shim-chat', 2, async () => false, 'gpt-6.3-astra')).toBe(true)
    expect(versionProbes).toBe(3)
  })
})
