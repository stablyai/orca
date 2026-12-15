import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  getAppEnvironment,
  hasAppEnvironment,
  setAppEnvironment,
  type AppEnvironment
} from '../../../../../shared/app-lifecycle/app-environment'
import {
  localOrchestrationCliCommand,
  resolveTerminalOrchestrationCliCommand
} from './orchestration-cli-command'

const APP_ENV_SLOT = Symbol.for('topo.host.appEnvironment')
let originalAppEnv: AppEnvironment | null = null

beforeEach(() => {
  originalAppEnv = hasAppEnvironment() ? getAppEnvironment() : null
})

afterEach(() => {
  if (originalAppEnv) {
    setAppEnvironment(originalAppEnv)
  } else {
    Reflect.deleteProperty(globalThis, APP_ENV_SLOT)
  }
})

describe('orchestration CLI command resolution', () => {
  it('uses topo-ide on native Linux desktops and keeps topo on headless Linux, SSH, macOS, and native Windows', () => {
    expect(
      resolveTerminalOrchestrationCliCommand({
        connectionId: null,
        isWsl: false,
        worktreeId: 'repo::/home/alice/repo',
        hostPlatform: 'linux',
        skipLinuxRename: false
      })
    ).toBe('topo-ide')

    expect(
      resolveTerminalOrchestrationCliCommand({
        connectionId: null,
        isWsl: false,
        worktreeId: 'repo::/home/alice/repo',
        hostPlatform: 'linux',
        skipLinuxRename: true
      })
    ).toBe('topo')

    expect(
      resolveTerminalOrchestrationCliCommand({
        connectionId: 'ssh-host-1',
        isWsl: false,
        worktreeId: 'repo::/home/alice/repo',
        hostPlatform: 'linux',
        skipLinuxRename: false
      })
    ).toBe('topo')

    expect(
      resolveTerminalOrchestrationCliCommand({
        connectionId: null,
        isWsl: false,
        worktreeId: 'repo::/home/alice/repo',
        runtimeCliCommand: 'topo-dev',
        hostPlatform: 'linux',
        skipLinuxRename: false
      })
    ).toBe('topo-dev')

    expect(
      resolveTerminalOrchestrationCliCommand({
        connectionId: null,
        isWsl: false,
        worktreeId: 'repo::/Users/alice/repo',
        hostPlatform: 'darwin'
      })
    ).toBe('topo')

    expect(
      resolveTerminalOrchestrationCliCommand({
        connectionId: null,
        isWsl: true,
        worktreeId: 'repo::\\\\wsl.localhost\\Ubuntu\\home\\alice\\repo',
        hostPlatform: 'win32'
      })
    ).toBe('topo-ide')

    const baseAppEnv: AppEnvironment = originalAppEnv ?? {
      getPath: () => '/tmp',
      getAppPath: () => '/tmp',
      getVersion: () => '0.0.0-test',
      isPackaged: () => true,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    }

    setAppEnvironment({
      ...baseAppEnv,
      isPackaged: () => true,
      getCliLauncherPath: () => null
    })
    expect(localOrchestrationCliCommand('linux')).toBe('topo-ide')

    setAppEnvironment({
      ...baseAppEnv,
      isPackaged: () => true,
      getCliLauncherPath: () => '/usr/local/bin/topo'
    })
    expect(localOrchestrationCliCommand('linux')).toBe('topo')
  })
})
