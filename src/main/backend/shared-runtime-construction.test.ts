import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../agent-hooks/server/agent-hook-server'
import { StatsCollector } from '../stats/collector'
import { partialRuntimeStore } from '../runtime/construction/test-context/runtime-store-partial-fixture'
import {
  attachSharedRuntimeHostPorts,
  bindSharedRuntimeAgentHooks,
  buildSharedRuntimeConstructionDeps,
  createSharedOrcaRuntime
} from './shared-runtime-construction'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-shared-runtime-'))
  tempDirs.push(dir)
  return dir
}

function makeStore() {
  return partialRuntimeStore({
    getSettings: () => ({})
  })
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('shared-runtime-construction', () => {
  it('defaults headless hosts to blocked desktop window status and Setup title', () => {
    const dataDir = makeTempDir()
    const store = makeStore()
    const hookServer = new AgentHookServer()
    const options = {
      store,
      stats: new StatsCollector(),
      claimSignerDataPath: dataDir,
      agentHookServer: hookServer
    }

    const { deps } = buildSharedRuntimeConstructionDeps(options)
    expect(deps.getDesktopWindowStatus?.()).toBe('blocked')
    expect(deps.attestAgentHookCompatibilityAuthority).toBeUndefined()
    expect(deps.onTerminalSideEffects).toBeUndefined()

    const { runtime } = createSharedOrcaRuntime(options)
    expect(runtime.getSetupTerminalTitle()).toBe('Setup')
  })

  it('wires desktop host ports, compatibility authority, and appearance subscription', () => {
    const dataDir = makeTempDir()
    const store = makeStore()
    const hookServer = new AgentHookServer()
    const sendTerminalSideEffects = vi.fn()
    const attachBrowserHost = vi.fn()
    const themeListeners: (() => void)[] = []
    let dark = false

    const desktopHost = {
      getSetupTerminalTitle: () => 'Localized Setup',
      getDesktopWindowStatus: () => 'openable' as const,
      sendTerminalSideEffects,
      attachBrowserHost,
      systemAppearance: {
        prefersDark: () => dark,
        onUpdated: (changed: () => void) => {
          themeListeners.push(changed)
        }
      }
    }

    const options = {
      store,
      stats: new StatsCollector(),
      claimSignerDataPath: dataDir,
      agentHookServer: hookServer,
      attestAgentHookCompatibilityAuthority: true,
      servedOrcaProfileId: 'profile-1',
      desktopHost
    }

    const { deps } = buildSharedRuntimeConstructionDeps(options)
    expect(deps.getDesktopWindowStatus?.()).toBe('openable')
    expect(deps.onTerminalSideEffects).toBe(sendTerminalSideEffects)
    expect(deps.attestAgentHookCompatibilityAuthority).toBeTypeOf('function')

    const { runtime, observedPaneIdentities } = createSharedOrcaRuntime(options)
    expect(runtime.getSetupTerminalTitle()).toBe('Localized Setup')

    const matcherSpy = vi.spyOn(hookServer, 'setCliWriterExecutionMatcher')
    const holdsSpy = vi.spyOn(hookServer, 'setClaudePermissionHolds')
    bindSharedRuntimeAgentHooks(runtime, hookServer, observedPaneIdentities)
    expect(matcherSpy).toHaveBeenCalledWith(observedPaneIdentities, runtime)
    expect(holdsSpy).toHaveBeenCalledWith(runtime.terminalWorkerApprovals)

    attachSharedRuntimeHostPorts(runtime, {
      desktopHost,
      followSystemAppearance: true
    })
    expect(attachBrowserHost).toHaveBeenCalledWith(runtime)
    expect(themeListeners).toHaveLength(1)
    dark = true
    themeListeners[0]()
  })
})
