import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) }
}))

import {
  MobileAgentHostContext,
  mobileAgentHostKey,
  UNRESOLVED_MOBILE_AGENT_HOST
} from '../../../../agents/mobile-agent-host-context'
import {
  getRegisteredAgentMark,
  rememberRegisteredAgentMarks,
  useRegisteredAgentMark
} from '../../../../agents/registered-agent-marks'
import { botAgentLabel, useBotAgentLabels } from '../../../../bots/core/mobile-bot-sheet-copy'
import {
  forgetHostInstallation,
  recordHostInstallation
} from '../../../../host-descriptors/direct-pairing-installations'
import {
  resolveMobileBotOfferDestinationHostScope,
  useMobileBotOfferDestinationHostScope
} from './mobile-bot-offer-destination-host'

const BASE_CAPS = {
  rewind: false,
  compact: false,
  threadGoal: false,
  contextUsage: false,
  imagePrompts: false,
  steering: 'queue' as const,
  approvalEnforcement: 'orca' as const
}

describe('resolveMobileBotOfferDestinationHostScope', () => {
  it('resolves a unique directly paired destination computer and shows its own custom agent mark', () => {
    rememberRegisteredAgentMarks(
      [
        {
          agent: 'my-acp-offer',
          displayName: 'Work',
          iconUrl: 'https://a.example/work.png',
          custom: true,
          capabilities: BASE_CAPS
        }
      ],
      'offer-host-a'
    )
    rememberRegisteredAgentMarks(
      [
        {
          agent: 'my-acp-offer',
          displayName: 'Personal',
          iconUrl: 'https://b.example/personal.png',
          custom: true,
          capabilities: BASE_CAPS
        }
      ],
      'offer-host-b'
    )

    const scope = resolveMobileBotOfferDestinationHostScope({
      destinationInstallationId: 'inst-b',
      directPairings: new Map([
        ['offer-host-a', { installationId: 'inst-a' }],
        ['offer-host-b', { installationId: 'inst-b' }]
      ]),
      activePairedHostId: 'offer-host-a'
    })

    expect(scope).toBe(mobileAgentHostKey('offer-host-b'))
    expect(botAgentLabel('my-acp-offer', scope)).toBe('Personal')
    expect(getRegisteredAgentMark('my-acp-offer', scope)?.iconUrl).toBe(
      'https://b.example/personal.png'
    )
  })

  it('resolves a relayed destination server under the active paired desktop', () => {
    rememberRegisteredAgentMarks(
      [
        {
          agent: 'my-acp-relay-offer',
          displayName: 'Work',
          iconUrl: 'https://a.example/work.png',
          custom: true,
          capabilities: BASE_CAPS
        }
      ],
      'offer-relay-a'
    )
    rememberRegisteredAgentMarks(
      [
        {
          agent: 'my-acp-relay-offer',
          displayName: 'Build Box',
          iconUrl: 'https://srv.example/build.png',
          custom: true,
          capabilities: BASE_CAPS
        }
      ],
      mobileAgentHostKey('offer-relay-a', 'runtime:srv-b')
    )

    const scope = resolveMobileBotOfferDestinationHostScope({
      destinationInstallationId: 'inst-srv-b',
      directPairings: new Map([['offer-relay-a', { installationId: 'inst-a' }]]),
      activePairedHostId: 'offer-relay-a',
      relayedServers: [
        {
          pairedHostId: 'offer-relay-a',
          servers: [{ hostId: 'runtime:srv-b', installationId: 'inst-srv-b' }]
        }
      ]
    })

    expect(scope).toBe(mobileAgentHostKey('offer-relay-a', 'runtime:srv-b'))
    expect(botAgentLabel('my-acp-relay-offer', scope)).toBe('Build Box')
    expect(getRegisteredAgentMark('my-acp-relay-offer', scope)?.iconUrl).toBe(
      'https://srv.example/build.png'
    )
  })

  it('fails closed to UNRESOLVED_MOBILE_AGENT_HOST when destination is unknown or ambiguous', () => {
    rememberRegisteredAgentMarks(
      [
        {
          agent: 'my-acp-unknown-dest',
          displayName: 'Work',
          iconUrl: 'https://a.example/work.png',
          custom: true,
          capabilities: BASE_CAPS
        }
      ],
      'offer-unknown-a'
    )

    const unknownScope = resolveMobileBotOfferDestinationHostScope({
      destinationInstallationId: 'inst-missing',
      directPairings: new Map([['offer-unknown-a', { installationId: 'inst-a' }]]),
      activePairedHostId: 'offer-unknown-a'
    })
    expect(unknownScope).toBe(UNRESOLVED_MOBILE_AGENT_HOST)
    expect(botAgentLabel('my-acp-unknown-dest', unknownScope)).toBe('My ACP Unknown Dest')
    expect(getRegisteredAgentMark('my-acp-unknown-dest', unknownScope)).toBeUndefined()

    const duplicateDirect = resolveMobileBotOfferDestinationHostScope({
      destinationInstallationId: 'inst-dup',
      directPairings: new Map([
        ['host-1', { installationId: 'inst-dup' }],
        ['host-2', { installationId: 'inst-dup' }]
      ])
    })
    expect(duplicateDirect).toBe(UNRESOLVED_MOBILE_AGENT_HOST)

    const duplicateRelay = resolveMobileBotOfferDestinationHostScope({
      destinationInstallationId: 'inst-dup-srv',
      activePairedHostId: 'host-a',
      relayedServers: [
        {
          pairedHostId: 'host-a',
          servers: [
            { hostId: 'runtime:srv-1', installationId: 'inst-dup-srv' },
            { hostId: 'runtime:srv-2', installationId: 'inst-dup-srv' }
          ]
        }
      ]
    })
    expect(duplicateRelay).toBe(UNRESOLVED_MOBILE_AGENT_HOST)

    expect(resolveMobileBotOfferDestinationHostScope({ destinationInstallationId: '   ' })).toBe(
      UNRESOLVED_MOBILE_AGENT_HOST
    )
  })

  it('prefers live client installationId over stale persisted direct pairing installationId', () => {
    const scope = resolveMobileBotOfferDestinationHostScope({
      destinationInstallationId: 'inst-new',
      directPairings: new Map([['host-b', { installationId: 'inst-old' }]]),
      clientInstallations: [{ hostId: 'host-b', installationId: 'inst-new' }]
    })
    expect(scope).toBe(mobileAgentHostKey('host-b'))

    const staleScope = resolveMobileBotOfferDestinationHostScope({
      destinationInstallationId: 'inst-old',
      directPairings: new Map([['host-b', { installationId: 'inst-old' }]]),
      clientInstallations: [{ hostId: 'host-b', installationId: 'inst-new' }]
    })
    expect(staleScope).toBe(UNRESOLVED_MOBILE_AGENT_HOST)
  })

  it('never inherits Computer A ambient MobileAgentHostContext for an unresolved remote offer and switches to Computer B once resolved', () => {
    rememberRegisteredAgentMarks(
      [
        {
          agent: 'my-acp-remote-hook',
          displayName: 'Work',
          iconUrl: 'https://a.example/work.png',
          custom: true,
          capabilities: BASE_CAPS
        }
      ],
      'hook-host-a'
    )
    rememberRegisteredAgentMarks(
      [
        {
          agent: 'my-acp-remote-hook',
          displayName: 'Personal',
          iconUrl: 'https://b.example/personal.png',
          custom: true,
          capabilities: BASE_CAPS
        }
      ],
      'hook-host-b'
    )

    let observedLabel = ''
    let observedIconUrl: string | undefined
    function Probe() {
      const scope = useMobileBotOfferDestinationHostScope({
        version: 1,
        installationId: 'inst-hook-b',
        label: 'Computer B'
      })
      const agentLabel = useBotAgentLabels(scope)
      const mark = useRegisteredAgentMark('my-acp-remote-hook', scope)
      observedLabel = agentLabel('my-acp-remote-hook')
      observedIconUrl = mark?.iconUrl
      return null
    }

    let renderer: TestRenderer.ReactTestRenderer | null = null
    try {
      act(() => {
        renderer = TestRenderer.create(
          React.createElement(
            MobileAgentHostContext.Provider,
            { value: mobileAgentHostKey('hook-host-a') },
            React.createElement(Probe)
          )
        )
      })
      // Unresolved Computer B must never inherit Computer A's Work label or icon.
      expect(observedLabel).toBe('My ACP Remote Hook')
      expect(observedIconUrl).toBeUndefined()

      // Once Computer B's pairing installationId is recorded, the offer resolves Computer B's own mark.
      act(() => {
        recordHostInstallation('hook-host-b', 'inst-hook-b')
      })
      expect(observedLabel).toBe('Personal')
      expect(observedIconUrl).toBe('https://b.example/personal.png')
    } finally {
      act(() => {
        renderer?.unmount()
      })
      forgetHostInstallation('hook-host-b')
    }
  })
})
