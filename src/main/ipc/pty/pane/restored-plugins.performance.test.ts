import { existsSync, mkdtempDisposableSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { detectBareShellPluginAgentsOnPath } from '../../../agent-hooks/installation/bare-shell-plugin-agent-presence'
import * as presence from '../../../agent-hooks/installation/local-agent-cli-presence'
import * as controls from '../../../agent-hooks/installation/managed-agent-hook-controls'
import {
  managedAgentHookEvents,
  waitingPlugins
} from '../../../agent-hooks/installation/managed-agent-hook-status-report'
import { createNodeServiceEnvironment } from '../../../backend/node-service-environment'
import { piTitlebarExtensionService as pi } from '../../../pi/managed-extensions/titlebar-extension-service'
import type { Store } from '../../../persistence/loading-store/store'
import { LocalPtyProvider } from '../../../providers/local-pty/local-pty-provider'
import { completePaneAdoption } from './complete-pane-adoption'

afterEach(() => {
  waitingPlugins.clear()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

// #76864 restored panes each scanned all the disabled destinations left by their siblings.
it.each([30, 300])(
  'shares the install across %i adoptions and catches a late pane switched on during reattach after Chat',
  async (count) => {
    using root = mkdtempDisposableSync(join(tmpdir(), 'orca-restore-'))
    const home = root.path
    vi.stubEnv('HOME', home).stubEnv('USERPROFILE', home).stubEnv('SHELL', '/bin/sh')
    vi.stubEnv('XDG_CONFIG_HOME', home).stubEnv('OPENCODE_CONFIG_DIR', undefined)
    let userData = home
    setAppEnvironment(
      createNodeServiceEnvironment({
        getPath: () => userData,
        getAppPath: () => home,
        getVersion: () => '0',
        isPackaged: () => false
      }).environment
    )
    mkdirSync(join(home, 'opencode'), { recursive: true })
    let settings = getDefaultSettings(home)
    settings.agentStatusHooksEnabled = true
    settings.agentHookAdmission = { version: 3, phase: 'settled', selectedHookIds: ['opencode'] }
    settings.agentCmdOverrides = { opencode: `"${process.execPath}"` }
    await vi.waitFor(async () => {
      expect(await detectBareShellPluginAgentsOnPath(settings)).toContain('opencode')
    })
    const provider = new LocalPtyProvider()
    vi.spyOn(provider, 'spawn').mockImplementation(async ({ sessionId }) => ({
      id: sessionId!,
      isReattach: true,
      wslDistro: null
    }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only settings and binding persistence are needed for adoption.
    const store = {
      getSettings: () => settings,
      parts: { ptyBindings: { persistPtyBinding: async () => true } }
    } as unknown as Store
    const adopt = (id: string) =>
      completePaneAdoption({
        runtime: undefined,
        store,
        provider,
        worktreeId: 'folder:f-1',
        owner: {
          tabId: id,
          leafId: '11111111-1111-4111-8111-111111111111',
          ptyId: id,
          hasPersistedBinding: true
        },
        spawnOptions: { cols: 80, rows: 24 }
      })
    const release = Promise.withResolvers<void>()
    const install = controls.installManagedAgentHooks
    const passes = vi
      .spyOn(controls, 'installManagedAgentHooks')
      .mockImplementationOnce(async (...args) => {
        const result = await install(...args)
        await release.promise
        return result
      })
    const entries = waitingPlugins.entries.bind(waitingPlugins)
    let visits = 0
    vi.spyOn(waitingPlugins, Symbol.iterator).mockImplementation(function* () {
      for (const entry of entries()) {
        visits++
        yield entry
      }
      return undefined
    })
    const changed = vi.fn()
    managedAgentHookEvents.on('changed', changed)
    vi.useFakeTimers({ toFake: ['setImmediate', 'setTimeout', 'clearTimeout'] })
    try {
      const panes = await Promise.all(Array.from({ length: count }, (_, i) => adopt(String(i))))
      await vi.runAllTimersAsync()
      expect(panes.every((p) => p?.outcome.kind === 'adopted')).toBe(true)
      expect([passes.mock.calls.length, changed.mock.calls.length, visits]).toEqual([1, 1, count])
      expect([...waitingPlugins.values()].some((files) => files.opencode)).toBe(false)
      const plugin = (base: string) => join(base, 'opencode', 'plugins', 'orca-opencode-status.js')
      expect(existsSync(plugin(home))).toBe(true)
      const late = join(home, 'late')
      mkdirSync(join(late, 'opencode'), { recursive: true })
      vi.stubEnv('XDG_CONFIG_HOME', late)
      const selected = settings
      settings = {
        ...selected,
        agentStatusHooksEnabled: false,
        agentHookAdmission: { version: 3, phase: 'settled', autoOff: true }
      }
      const reopening = adopt('late')
      settings = selected
      await reopening
      await vi.runAllTimersAsync()
      release.resolve()
      await vi.runAllTimersAsync()
      expect(existsSync(plugin(late))).toBe(true)
      expect([passes.mock.calls.length, changed.mock.calls.length, visits]).toEqual([
        2,
        2,
        2 * count + 1
      ])

      // #77224 A cold search can outlive the spawn deadline on either side of the choice.
      const search = vi.spyOn(presence, 'detectLocalTuiAgentCliPresence')
      for (const order of ['choice-first', 'search-first']) {
        const dir = join(home, order)
        mkdirSync(join(dir, 'opencode'), { recursive: true })
        vi.stubEnv('XDG_CONFIG_HOME', dir)
        settings = {
          ...selected,
          agentCmdOverrides: { opencode: dir },
          agentStatusHooksEnabled: false,
          agentHookAdmission: { version: 3, phase: 'waiting' }
        }
        userData = dir
        const ompHome = join(dir, 'omp-home')
        mkdirSync(ompHome, { recursive: true })
        vi.stubEnv('ORCA_OMP_SOURCE_AGENT_DIR', ompHome)
        const beforeQuit = (cliOnPath: boolean) =>
          pi.buildPtyEnv(order + Number(cliOnPath), ompHome, 'omp', { waiting: true, cliOnPath })
            .ORCA_OMP_STATUS_EXTENSION
        const fallback = beforeQuit(false)
        const extension = beforeQuit(true)
        expect(extension).toBe(join(ompHome, 'extensions', 'orca-agent-status.ts'))
        expect(fallback).not.toBe(extension)
        waitingPlugins.clear()
        const probe = Promise.withResolvers<void>()
        search.mockReturnValueOnce(
          probe.promise.then(() => ({
            omp: { state: 'found', executablePath: process.execPath },
            opencode: { state: 'found', executablePath: process.execPath }
          }))
        )
        const choose = async () => {
          settings = {
            ...selected,
            // Only the delayed shell probe sees these CLIs, so the home pass cannot install first.
            agentCmdOverrides: { opencode: join(dir, 'missing'), omp: join(dir, 'missing') },
            agentHookAdmission: {
              version: 3,
              phase: 'settled',
              selectedHookIds: ['opencode', 'omp']
            }
          }
          await controls.installManagedAgentHooks(settings, { agents: ['opencode', 'omp'] })
        }
        await Promise.all(Array.from({ length: count }, (_, i) => adopt(order + i)))
        await vi.advanceTimersByTimeAsync(201)
        if (order === 'choice-first') {
          await choose()
        }
        expect(existsSync(plugin(dir))).toBe(false)
        expect.soft(existsSync(fallback), order).toBe(order === 'choice-first')
        expect(existsSync(extension)).toBe(false)
        probe.resolve()
        await vi.runAllTimersAsync()
        if (order === 'search-first') {
          expect(existsSync(plugin(dir))).toBe(false)
          expect(existsSync(fallback) || existsSync(extension)).toBe(false)
          await choose()
        }
        expect.soft(existsSync(fallback), order).toBe(true)
        expect.soft(existsSync(extension), order).toBe(true)
        expect.soft(existsSync(plugin(dir)), order).toBe(true)
      }
      // Each order has one shared pane probe and one explicit enable.
      expect(search).toHaveBeenCalledTimes(4)
    } finally {
      release.resolve()
      managedAgentHookEvents.off('changed', changed)
    }
  }
)
