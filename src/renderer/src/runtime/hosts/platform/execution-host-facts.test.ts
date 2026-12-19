import { afterEach, describe, expect, it } from 'vitest'
import { buildAgentStartupPlan } from '../../../../../shared/agent-launch/startup/tui-agent-startup'
import { WINDOWS_GIT_BASH_SHELL } from '../../../../../shared/shell/launch/windows-terminal-shell'
import { setLocalRuntimeCapabilitiesForTests } from '../capabilities/local-runtime-capabilities'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { setRelayedWslHosts } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { runtimeHostPlatform } from '@/components/terminal-pane/pty-transport/host-ownership/pty-owner-machine-platform'
import {
  resolveExecutionHostAgentStartupShell,
  resolveRepoExecutionHostPlatform
} from './execution-host-facts'

afterEach(() => {
  setLocalRuntimeCapabilitiesForTests(null)
  setRelayedWslHosts([])
})

describe('resolveExecutionHostAgentStartupShell with missing Git Bash', () => {
  it('resolves local and paired Windows hosts to PowerShell when Git Bash is unavailable', () => {
    setLocalRuntimeCapabilitiesForTests([], false)
    const localShell = resolveExecutionHostAgentStartupShell(
      { kind: 'known', platform: 'win32', hostKind: 'local' },
      WINDOWS_GIT_BASH_SHELL
    )
    expect(localShell).toBe('powershell')

    const plan = buildAgentStartupPlan({
      agent: 'claude',
      prompt: "fix C:\\repo\\app's bug",
      cmdOverrides: {},
      platform: 'win32',
      shell: localShell
    })
    expect(plan?.launchCommand).toBe("claude '--' 'fix C:\\repo\\app''s bug'")

    const remoteShell = resolveExecutionHostAgentStartupShell(
      {
        kind: 'known',
        platform: 'win32',
        hostKind: 'runtime',
        terminalWindowsShell: WINDOWS_GIT_BASH_SHELL,
        gitBashAvailable: false
      },
      WINDOWS_GIT_BASH_SHELL
    )
    expect(remoteShell).toBe('powershell')
  })

  it('keeps POSIX when Git Bash is available or unreported by an older paired host', () => {
    setLocalRuntimeCapabilitiesForTests([], true)
    expect(
      resolveExecutionHostAgentStartupShell(
        { kind: 'known', platform: 'win32', hostKind: 'local' },
        WINDOWS_GIT_BASH_SHELL
      )
    ).toBe('posix')
    expect(
      resolveExecutionHostAgentStartupShell(
        {
          kind: 'known',
          platform: 'win32',
          hostKind: 'runtime',
          terminalWindowsShell: WINDOWS_GIT_BASH_SHELL
        },
        'powershell.exe'
      )
    ).toBe('posix')
  })
})

describe('resolveRepoExecutionHostPlatform for a paired machine’s relayed WSL host', () => {
  const state = { sshConnectionStates: new Map(), sshStateByEnvironment: new Map() }
  const relayedEnvironmentId = toRelayedWslHostEnvironmentId({
    pairedEnvironmentId: 'windows-pc',
    hostEnvironmentId: 'wsl-ubuntu'
  })
  const machineStatus: RuntimeStatus = {
    runtimeId: 'windows-runtime',
    rendererGraphEpoch: 1,
    graphStatus: 'ready',
    authoritativeWindowId: null,
    liveTabCount: 0,
    liveLeafCount: 0
  }
  // Its paired machine, connected: a relayed host is reachable only while that machine is.
  const machineLive = () => new Map([['windows-pc', { status: machineStatus, checkedAt: 1 }]])

  it('knows the host runs Linux although its paired machine relays no status for it', () => {
    const fact = resolveRepoExecutionHostPlatform(
      state,
      machineLive(),
      {
        executionHostId: toRuntimeExecutionHostId(relayedEnvironmentId),
        path: '/home/me/project'
      },
      () => undefined
    )
    expect(fact).toEqual({ kind: 'known', platform: 'linux', hostKind: 'runtime' })
    expect(runtimeHostPlatform(new Map(), relayedEnvironmentId)).toBe('linux')
  })

  it.each([
    ['stopped', { stopped: true as const }, 'reconnectServer', /Start it in Quibo on Windows PC/],
    ['outdated', { needsUpdate: true as const }, 'updateServer', /Update Quibo .* on Windows PC/],
    [
      'unreachable',
      { relay: 'unavailable' as const },
      'reconnectServer',
      /start it in Quibo on Windows PC/
    ]
  ])('withholds a launch on a %s host as its machine lists it', (_c, patch, recovery, reason) => {
    setRelayedWslHosts([
      {
        environmentId: relayedEnvironmentId,
        pairedEnvironmentId: 'windows-pc',
        pairedName: 'Windows PC',
        label: 'Ubuntu',
        distro: 'Ubuntu',
        relay: 'ready',
        ...patch
      }
    ])
    const fact = resolveRepoExecutionHostPlatform(
      state,
      machineLive(),
      { executionHostId: toRuntimeExecutionHostId(relayedEnvironmentId), path: '/home/me' },
      () => undefined
    )
    expect(fact).toMatchObject({
      kind: 'withheld',
      recovery,
      reason: expect.stringMatching(reason)
    })
  })

  // Its machine lists a host it stopped idle as unrelayable, with idle set (#66662).
  const listIdle = (patch: { stopped?: true } = {}) =>
    setRelayedWslHosts([
      {
        environmentId: relayedEnvironmentId,
        pairedEnvironmentId: 'windows-pc',
        pairedName: 'Windows PC',
        label: 'Ubuntu',
        distro: 'Ubuntu',
        relay: 'unavailable',
        idle: true,
        ...patch
      }
    ])
  const factOn = (statuses: Parameters<typeof resolveRepoExecutionHostPlatform>[1]) =>
    resolveRepoExecutionHostPlatform(
      state,
      statuses,
      { executionHostId: toRuntimeExecutionHostId(relayedEnvironmentId), path: '/home/me' },
      () => undefined
    )

  it('withholds a launch on a host its machine stopped idle as asleep, with a Wake target', () => {
    listIdle()
    expect(factOn(machineLive())).toEqual({
      kind: 'withheld',
      reason: 'Ubuntu on Windows PC is asleep. Wake it to continue.',
      recoveryMessage: 'Ubuntu on Windows PC is asleep. Wake it to continue.',
      recovery: 'wakeHost',
      wakeEnvironmentId: relayedEnvironmentId
    })
  })

  it('says stopped over idle, and offline when its machine is not connected', () => {
    listIdle({ stopped: true })
    expect(factOn(machineLive())).toMatchObject({ recovery: 'reconnectServer' })
    listIdle()
    expect(factOn(new Map([['windows-pc', { status: null, checkedAt: 1 }]]))).toMatchObject({
      recovery: 'reconnectServer',
      reason: expect.stringMatching(/Quibo on Windows PC isn’t connected/)
    })
  })

  it('says to reconnect when the machine is offline, though its last list said ready', () => {
    setRelayedWslHosts([
      {
        environmentId: relayedEnvironmentId,
        pairedEnvironmentId: 'windows-pc',
        pairedName: 'Windows PC',
        label: 'Ubuntu',
        distro: 'Ubuntu',
        relay: 'ready'
      }
    ])
    const offline = new Map([['windows-pc', { status: null, checkedAt: 1 }]])
    const fact = resolveRepoExecutionHostPlatform(
      state,
      offline,
      { executionHostId: toRuntimeExecutionHostId(relayedEnvironmentId), path: '/home/me' },
      () => undefined
    )
    expect(fact).toMatchObject({
      kind: 'withheld',
      recovery: 'reconnectServer',
      reason: expect.stringMatching(/Quibo on Windows PC isn’t connected/)
    })
    expect(fact).not.toHaveProperty('pending')
  })

  it('still withholds the OS of a paired server that has not reported one', () => {
    const fact = resolveRepoExecutionHostPlatform(
      state,
      new Map(),
      { executionHostId: toRuntimeExecutionHostId('windows-pc'), path: 'C:\\project' },
      () => undefined
    )
    expect(fact).toMatchObject({ kind: 'withheld', recovery: 'reconnectServer' })
    expect(runtimeHostPlatform(new Map(), 'windows-pc')).toBeNull()
  })
})
