import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WSL_HOSTS_INTERNAL_GATE_ENV } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-internal-gate'
import { configureWslHostsGateFromDisk } from './wsl-host-gate-startup'
import {
  adoptWslHostsGate,
  resolvedWslHostsGate,
  WSL_MOVE_ORCHESTRATOR_AUTO_ENV
} from './wsl-host-gate'
import { wslHostsPolicyCacheFileName } from './wsl-hosts-policy-live-update'
import {
  assertWslBridgePathOnline,
  resetWslBridgeOfflineForTests,
  setWslBridgeOfflineProjectRoots,
  wslBridgeOffline,
  wslBridgeOfflineDistroOfPath,
  wslBridgeOfflineProjectRoots
} from './wsl-bridge-offline'
import { wslBridgeOfflineState } from './wsl-bridge-offline-rollout'
import { resetWslMoveAutoMoveForTests } from './wsl-move-auto-move-policy'
import { PACKAGED } from './wsl-move-auto-move-install.test-support'

const STABLE = '1.4.400'
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!

describe('the bridge offline gate at launch', () => {
  let userDataPath: string
  const cache = (fields: Record<string, unknown>): void =>
    writeFileSync(
      join(userDataPath, wslHostsPolicyCacheFileName('stable')),
      JSON.stringify({ version: 1, revision: 1, wslHosts: 'allow', ...fields })
    )

  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'wsl-bridge-offline-'))
    Object.defineProperty(process, 'platform', { value: 'win32' })
    resetWslMoveAutoMoveForTests()
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform)
    vi.unstubAllEnvs()
    resetWslBridgeOfflineForTests()
    resetWslMoveAutoMoveForTests()
    rmSync(userDataPath, { recursive: true, force: true })
  })

  const launch = (version = STABLE, packaging: { isPackaged: boolean } = PACKAGED): Promise<void> =>
    configureWslHostsGateFromDisk(userDataPath, version, packaging)

  it('is offline on every Windows launch, whatever the gate, a policy or automatic moves say', async () => {
    const launches: [string, () => void | Promise<void>][] = [
      ['released build', () => launch()],
      ['unpackaged dev run', () => launch('0.0.0-dev', { isPackaged: false })],
      ['closed gate', () => (vi.stubEnv(WSL_HOSTS_INTERNAL_GATE_ENV, '0'), launch())],
      ['automatic moves off', () => (vi.stubEnv(WSL_MOVE_ORCHESTRATOR_AUTO_ENV, '0'), launch())],
      ['block', () => (cache({ wslHosts: 'block', bridgeOffline: false }), launch())]
    ]
    for (const [name, run] of launches) {
      resetWslBridgeOfflineForTests()
      await run()
      expect(wslBridgeOffline(), name).toBe(true)
      expect(wslBridgeOfflineState(), name).toBe('on')
    }
  })

  it('leaves a project Stage 2 already moved alone, and covers the one it hasn’t', async () => {
    await launch()
    const unmoved = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\left'
    // After the move the row runs on the distro's host; seen from Windows its files are still
    // under the distro, but nothing reaches them through the bridge.
    const moved = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\moved'
    setWslBridgeOfflineProjectRoots(() =>
      wslBridgeOfflineProjectRoots({
        getRepos: () => [
          { id: 'left', path: unmoved, executionHostId: 'local' },
          { id: 'moved', path: moved, executionHostId: 'runtime:wsl-ubuntu' }
        ],
        getFolderWorkspaces: () => [],
        getAllWorktreeMeta: () => ({})
      })
    )
    expect(wslBridgeOfflineDistroOfPath(unmoved)).toBe('Ubuntu')
    expect(wslBridgeOfflineDistroOfPath(moved)).toBeNull()
    expect(() => assertWslBridgePathOnline(`${moved}\\src`)).not.toThrow()
  })

  it("hands main's answer to a backend core", async () => {
    await launch()
    const gate = resolvedWslHostsGate()
    // A fresh backend process: nothing of main's launch state, only the handed answer.
    resetWslBridgeOfflineForTests()
    adoptWslHostsGate(gate)
    expect(wslBridgeOffline()).toBe(true)
  })
})
