import { describe, expect, it } from 'vitest'
import { routeMarkdownHref } from '../../components/markdown/links/markdown-href-routing'
import {
  resolveMobileClientFocusTarget,
  resolveMobileClientFocusTargets,
  resolveMobileTerminalEnvironmentTargets
} from './mobile-terminal-link-target'

describe('mobile terminal links and --on-client target resolution', () => {
  const directHosts = [
    {
      hostId: 'host-build',
      name: 'Build Server',
      machineName: 'build-box.local',
      runtimeId: 'rt-build',
      installationId: 'inst-build'
    },
    {
      hostId: 'host-laptop',
      name: 'My Laptop',
      machineName: 'macbook-pro',
      runtimeId: 'rt-laptop',
      installationId: 'inst-laptop'
    }
  ]

  const relayedHosts = [
    // Relayed duplicate of Build Server (also directly paired above) should prefer direct pairing.
    {
      pairedHostId: 'host-laptop',
      executionHost: 'runtime:env-build-relayed' as const,
      name: 'Build Server',
      installationId: 'inst-build'
    },
    {
      pairedHostId: 'host-laptop',
      executionHost: 'runtime:env-dev' as const,
      name: 'Dev Box',
      installationId: 'inst-dev'
    }
  ]

  it('routes terminal: markdown hrefs before file/web routing', () => {
    expect(routeMarkdownHref('terminal:Build%20Server:term_gate_1')).toEqual({
      kind: 'terminal',
      reference: { environment: 'Build Server', handle: 'term_gate_1' }
    })
    expect(routeMarkdownHref('terminal:term_local_2')).toEqual({
      kind: 'terminal',
      reference: { environment: null, handle: 'term_local_2' }
    })
  })

  it('resolves bare, local, directly paired, and desktop-relayed terminal targets without duplicate ambiguity', () => {
    expect(
      resolveMobileTerminalEnvironmentTargets(
        { environment: null, handle: 'term_1' },
        { hostId: 'host-laptop', executionHost: 'runtime:env-dev' },
        directHosts,
        relayedHosts
      )
    ).toEqual({
      kind: 'targets',
      targets: [{ hostId: 'host-laptop', executionHost: 'runtime:env-dev' }]
    })

    expect(
      resolveMobileTerminalEnvironmentTargets(
        { environment: 'local', handle: 'term_1' },
        { hostId: 'host-laptop', executionHost: 'runtime:env-dev' },
        directHosts,
        relayedHosts
      )
    ).toEqual({
      kind: 'targets',
      targets: [
        { hostId: 'host-laptop', executionHost: 'runtime:env-dev' },
        { hostId: 'host-laptop' }
      ]
    })

    // Direct pairing comes first over relayed twin with matching installationId while keeping the relay route as fallback.
    expect(
      resolveMobileTerminalEnvironmentTargets(
        { environment: 'Build Server', handle: 'term_1' },
        { hostId: 'host-laptop' },
        directHosts,
        relayedHosts
      )
    ).toEqual({
      kind: 'targets',
      targets: [
        { hostId: 'host-build' },
        { hostId: 'host-laptop', executionHost: 'runtime:env-build-relayed' }
      ]
    })

    expect(
      resolveMobileTerminalEnvironmentTargets(
        { environment: 'Dev Box', handle: 'term_1' },
        { hostId: 'host-build' },
        directHosts,
        relayedHosts
      )
    ).toEqual({
      kind: 'targets',
      targets: [{ hostId: 'host-laptop', executionHost: 'runtime:env-dev' }]
    })

    expect(
      resolveMobileTerminalEnvironmentTargets(
        { environment: 'macbook-pro', handle: 'term_1' },
        { hostId: 'host-build' },
        directHosts,
        relayedHosts
      )
    ).toEqual({
      kind: 'targets',
      targets: [{ hostId: 'host-laptop' }]
    })
  })

  it('resolves incoming --on-client focus requests for origin, direct hosts, and relayed servers', () => {
    expect(resolveMobileClientFocusTarget('host-build', {}, directHosts, relayedHosts)).toEqual({
      hostId: 'host-build'
    })
    expect(
      resolveMobileClientFocusTarget(
        'host-build',
        { targetRuntimeId: 'rt-laptop', environmentName: 'My Laptop' },
        directHosts,
        relayedHosts
      )
    ).toEqual({ hostId: 'host-laptop' })
    expect(
      resolveMobileClientFocusTarget(
        'host-build',
        { environmentId: 'env-dev', environmentName: 'Dev Box' },
        directHosts,
        relayedHosts
      )
    ).toEqual({ hostId: 'host-laptop', executionHost: 'runtime:env-dev' })
    expect(
      resolveMobileClientFocusTarget(
        'host-build',
        { targetRuntimeId: 'rt-missing', environmentName: 'Nowhere' },
        directHosts,
        relayedHosts
      )
    ).toBeNull()
  })

  it('keeps relay environment selectors and relay names resolving to the direct pairing when superseded', () => {
    const renamedRelay = [
      {
        pairedHostId: 'host-laptop',
        executionHost: 'runtime:env-build-relayed' as const,
        name: 'Build Box',
        installationId: 'inst-build'
      }
    ]
    const expectedRoutes = [
      { hostId: 'host-build' },
      { hostId: 'host-laptop', executionHost: 'runtime:env-build-relayed' }
    ]

    expect(
      resolveMobileTerminalEnvironmentTargets(
        { environment: 'env-build-relayed', handle: 'term_1' },
        { hostId: 'host-laptop' },
        directHosts,
        renamedRelay
      )
    ).toEqual({
      kind: 'targets',
      targets: expectedRoutes
    })

    expect(
      resolveMobileTerminalEnvironmentTargets(
        { environment: 'runtime:env-build-relayed', handle: 'term_1' },
        { hostId: 'host-laptop' },
        directHosts,
        renamedRelay
      )
    ).toEqual({
      kind: 'targets',
      targets: expectedRoutes
    })

    // Relay's environment label stays selectable as an alias even when the direct pairing has a different name.
    expect(
      resolveMobileTerminalEnvironmentTargets(
        { environment: 'Build Box', handle: 'term_1' },
        { hostId: 'host-laptop' },
        directHosts,
        renamedRelay
      )
    ).toEqual({
      kind: 'targets',
      targets: expectedRoutes
    })

    expect(
      resolveMobileClientFocusTargets(
        'host-laptop',
        { environmentName: 'Build Box' },
        directHosts,
        renamedRelay
      )
    ).toEqual(expectedRoutes)
  })

  it('reconciles a disconnected direct pairing with its relayed twin via retained installationId while keeping distinct same-name servers ambiguous', () => {
    const idleDirectWithRetainedId = [
      {
        hostId: 'host-build',
        name: 'Build Server',
        runtimeId: null,
        installationId: 'inst-build',
        hasLiveStatus: false
      }
    ]
    expect(
      resolveMobileTerminalEnvironmentTargets(
        { environment: 'Build Server', handle: 'term_1' },
        { hostId: 'host-laptop' },
        idleDirectWithRetainedId,
        relayedHosts
      )
    ).toEqual({
      kind: 'targets',
      targets: [
        { hostId: 'host-build' },
        { hostId: 'host-laptop', executionHost: 'runtime:env-build-relayed' }
      ]
    })

    const distinctSameNameDirect = [
      {
        hostId: 'host-build-other',
        name: 'Build Server',
        runtimeId: null,
        installationId: 'inst-build-other',
        hasLiveStatus: false
      }
    ]
    expect(
      resolveMobileTerminalEnvironmentTargets(
        { environment: 'Build Server', handle: 'term_1' },
        { hostId: 'host-laptop' },
        distinctSameNameDirect,
        relayedHosts
      )
    ).toEqual({ kind: 'ambiguous' })
  })

  it('merges relayed twin entries sharing an installationId while keeping distinct same-name servers ambiguous', () => {
    const dualDesktopRelays = [
      {
        pairedHostId: 'desktop-a',
        executionHost: 'runtime:env-dev-a' as const,
        name: 'Dev Box',
        installationId: 'inst-dev'
      },
      {
        pairedHostId: 'desktop-b',
        executionHost: 'runtime:env-dev-b' as const,
        name: 'Dev Box',
        installationId: 'inst-dev'
      }
    ]

    expect(
      resolveMobileTerminalEnvironmentTargets(
        { environment: 'Dev Box', handle: 'term_1' },
        { hostId: 'desktop-a' },
        [],
        dualDesktopRelays
      )
    ).toEqual({
      kind: 'targets',
      targets: [
        { hostId: 'desktop-a', executionHost: 'runtime:env-dev-a' },
        { hostId: 'desktop-b', executionHost: 'runtime:env-dev-b' }
      ]
    })

    expect(
      resolveMobileTerminalEnvironmentTargets(
        { environment: 'inst-dev', handle: 'term_1' },
        { hostId: 'desktop-a' },
        [],
        dualDesktopRelays
      )
    ).toEqual({
      kind: 'targets',
      targets: [
        { hostId: 'desktop-a', executionHost: 'runtime:env-dev-a' },
        { hostId: 'desktop-b', executionHost: 'runtime:env-dev-b' }
      ]
    })

    expect(
      resolveMobileClientFocusTargets(
        'desktop-a',
        { environmentName: 'Dev Box' },
        [],
        dualDesktopRelays
      )
    ).toEqual([
      { hostId: 'desktop-a', executionHost: 'runtime:env-dev-a' },
      { hostId: 'desktop-b', executionHost: 'runtime:env-dev-b' }
    ])

    const distinctSameNameRelays = [
      {
        pairedHostId: 'desktop-a',
        executionHost: 'runtime:env-dev-1' as const,
        name: 'Dev Box',
        installationId: 'inst-dev-1'
      },
      {
        pairedHostId: 'desktop-b',
        executionHost: 'runtime:env-dev-2' as const,
        name: 'Dev Box',
        installationId: 'inst-dev-2'
      }
    ]

    expect(
      resolveMobileTerminalEnvironmentTargets(
        { environment: 'Dev Box', handle: 'term_1' },
        { hostId: 'desktop-a' },
        [],
        distinctSameNameRelays
      )
    ).toEqual({ kind: 'ambiguous' })
  })
})
