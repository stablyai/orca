import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentHookTarget } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { CodexManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import { toWindowsWslPath } from '../../../shared/file-access/wsl-paths'
import { WSL_AGENT_HOOK_REMOVAL_HELPER_FILENAME } from '../../../shared/remote-runtime/orcad-distribution/remote-bundle-artifacts'
import type { WslSpec } from '../../wsl/execution/wsl-runner'
import { applyAgentStatusHooksEnabled } from '../installation/managed-agent-hook-controls'
import { removeRunningWslGuestHooks } from './wsl-guest-hook-removal'
import { trackWslGuestHookWriter } from './wsl-guest-hook-writers'

const boundary = vi.hoisted(() => ({
  running: vi.fn<() => Promise<{ status: 'confirmed'; distros: string[] }>>(),
  freshState: vi.fn<() => Promise<'running' | 'stopped'>>(),
  wsl: vi.fn<
    (spec: WslSpec) => Promise<{ code: number | null; stdout: string; timedOut: boolean }>
  >(),
  remove: vi.fn()
}))

vi.mock('../../wsl/discovery/wsl-background-distro-gate', () => ({
  readConfirmedRunningWslDistros: boundary.running,
  readWslDistroRunningState: boundary.freshState
}))
vi.mock('../../wsl/execution/wsl-runner', () => ({ runWslProcess: boundary.wsl }))
vi.mock('../../wsl/execution/relay-bundle-paths', () => ({
  relayBundleCandidates: () => [root]
}))
vi.mock('../../codex/trust/project-trust/codex-project-trust-worker-client', () => ({
  runCodexHookRemovalOnTrustWorker: boundary.remove
}))
vi.mock('../../codex/hooks/installation/codex-saved-account-hook-removal', () => ({
  removeSavedHostCodexAccountHooks: async () => []
}))
vi.mock('../installation/managed-agent-hook-registry', () => ({
  MANAGED_AGENT_HOOK_INSTALLERS: [],
  MANAGED_AGENT_HOOK_SCRIPT_REFRESHERS: [],
  MANAGED_AGENT_HOOK_REMOVERS: []
}))
vi.mock('../installation/local-agent-cli-presence', () => ({
  detectLocalManagedAgentCliPresence: async () => ({})
}))

const platform = Object.getOwnPropertyDescriptor(process, 'platform')
let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-wsl-remove-perf-'))
  vi.resetAllMocks()
  boundary.running.mockResolvedValue({ status: 'confirmed', distros: [] })
  boundary.freshState.mockResolvedValue('running')
  boundary.remove.mockResolvedValue({ status: 'removed' })
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
})
afterEach(() => {
  if (platform) {
    Object.defineProperty(process, 'platform', platform)
  }
  rmSync(root, { recursive: true, force: true })
})

describe('WSL Remove operation counts', () => {
  it.skipIf(process.platform === 'win32').each([
    [10, 2],
    [100, 2],
    [100, 20]
  ])('classifies %i accounts once and checks them in %i guest commands', async (size, count) => {
    const running = Array.from({ length: count }, (_, index) => `distro-${index}`)
    boundary.running.mockResolvedValue({ status: 'confirmed', distros: running })
    boundary.wsl.mockImplementation(async (spec) => {
      await spec.beforeSpawn?.()
      return new Promise((resolve, reject) => {
        if (spec.script === undefined || !spec.distro) {
          reject(new Error('Expected a distro ownership script.'))
          return
        }
        const child = execFile(
          '/bin/bash',
          ['-c', spec.script],
          { env: { ...process.env, HOME: join(root, spec.distro) } },
          (error, stdout) => {
            if (error) {
              reject(error)
            } else {
              resolve({ code: 0, stdout, timedOut: false })
            }
          }
        )
        child.stdin?.end(spec.input)
      })
    })
    let classifications = 0
    const accounts: CodexManagedAccount[] = Array.from({ length: size + 2 }, (_, index) => {
      const distro = index === size + 1 ? 'stopped' : running[index % count]
      const id = `account-${index}`
      const linuxPath = join(root, distro, '.local/share/orca/codex-accounts', id, 'home')
      mkdirSync(linuxPath, { recursive: true })
      writeFileSync(join(linuxPath, '.orca-managed-home'), index === size ? 'foreign\n' : `${id}\n`)
      return {
        id,
        email: '',
        get managedHomePath() {
          classifications++
          return toWindowsWslPath(linuxPath, distro.toUpperCase())
        },
        createdAt: 0,
        updatedAt: 0,
        lastAuthenticatedAt: 0
      }
    })

    await applyAgentStatusHooksEnabled(
      true,
      { codexManagedAccounts: accounts, disabledTuiAgents: ['codex'] },
      { agents: ['codex'], shouldHydrateShellPath: false }
    )
    expect(classifications).toBe(size + 2)
    expect(boundary.wsl.mock.calls.map(([spec]) => spec.distro)).toEqual(running)
    expect(boundary.remove).toHaveBeenCalledTimes(size + 2 * count)
  })

  it.each<AgentHookTarget>(['codex', 'cursor'])(
    'refuses the %s helper when a distro stops before spawn',
    async (agent) => {
      boundary.running.mockResolvedValue({ status: 'confirmed', distros: ['stopping'] })
      writeFileSync(join(root, WSL_AGENT_HOOK_REMOVAL_HELPER_FILENAME), '')
      const launched = vi.fn()
      boundary.wsl.mockImplementation(async (spec) => {
        boundary.freshState.mockResolvedValue('stopped')
        await spec.beforeSpawn?.()
        launched()
        return { code: 0, stdout: '', timedOut: false }
      })

      expect(await removeRunningWslGuestHooks([agent], [])).toEqual(new Set([agent]))
      expect(launched).not.toHaveBeenCalled()
      expect(boundary.remove).not.toHaveBeenCalled()
    }
  )

  it('finishes Remove while an unrelated writer stays suspended, and waits on that writer for its agent', async () => {
    const held = Promise.withResolvers<void>()
    const writer = trackWslGuestHookWriter('claude', () => held.promise)
    const unrelated = applyAgentStatusHooksEnabled(
      true,
      { disabledTuiAgents: ['cursor'] },
      { agents: ['cursor'], shouldHydrateShellPath: false }
    )
    const conflicting = applyAgentStatusHooksEnabled(
      true,
      { disabledTuiAgents: ['claude'] },
      { agents: ['claude'], shouldHydrateShellPath: false }
    )
    const completed = vi.fn()
    void unrelated.then(completed)
    try {
      await setImmediate()
      expect(completed).toHaveBeenCalledTimes(1)
      expect(boundary.running).toHaveBeenCalledTimes(1)
    } finally {
      held.resolve()
      await Promise.allSettled([writer, unrelated, conflicting])
    }
    expect(boundary.running).toHaveBeenCalledTimes(2)
  })

  it('skips a queued guest removal when its agent is re-enabled before the writer settles', async () => {
    const held = Promise.withResolvers<void>()
    const writer = trackWslGuestHookWriter('cursor', () => held.promise)
    let disabled = true
    const removal = removeRunningWslGuestHooks(['cursor'], [], () => disabled)
    disabled = false
    held.resolve()
    await Promise.all([removal, writer])

    expect(boundary.running).not.toHaveBeenCalled()
  })
})
