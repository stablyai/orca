import { describe, expect, it } from 'vitest'
import { GROK_LAUNCH_SPEC } from '../../../agent-acp/acp-launch-registry'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../antigravity/acp/antigravity-acp-launch-spec'
import { DSH_LAUNCH_SPEC } from '../../../dsh/dsh-acp-launch-spec'
import {
  providerRelayAgentOpensEnded,
  providerRelayAgentReattachable
} from '../../../provider-relay/provider-relay-agent-capabilities'
import { acpRelayLaunchIdentity } from '../acp-kept-agent'
import { keptAcpLaunchPermission } from '../acp-kept-launch-permission'
import { registerAcpRelayAgent } from '../acp-relay-work-markers'

// As Grok: full access is only a launch argument.
const spec = {
  permissionModeConfig: undefined,
  args: ({ fullAccess }: { fullAccess: boolean }) =>
    fullAccess ? ['agent', '--always-approve', 'stdio'] : ['agent', 'stdio']
}
const kept = { reattached: true, child: { pid: 42 } } as const
const ask = { permissionMode: 'ask' as const }
const chat = { fullAccess: false }

describe('kept ACP launch permission', () => {
  it('reports the full access a kept agent was launched with, whatever the chat now says', async () => {
    const granted = await keptAcpLaunchPermission(spec, kept, chat, ask, async () =>
      ['grok', 'agent', '--always-approve', 'stdio'].join('\0')
    )
    expect(granted).toMatchObject({ permission: 'full-access', launchArgsGrantFullAccess: true })
    // A command line that can't be read is treated as granted, never as Ask.
    const unread = await keptAcpLaunchPermission(spec, kept, chat, ask, async () => undefined)
    expect(unread).toMatchObject({ permission: 'full-access', launchArgsGrantFullAccess: true })
    const plain = await keptAcpLaunchPermission(
      spec,
      kept,
      chat,
      ask,
      async () => 'grok agent stdio'
    )
    expect(plain).toMatchObject({ permission: 'ask', launchArgsGrantFullAccess: false })
  })

  it('distinguishes env-granted full-access relays from legacy relays and tags them rollback-safely', async () => {
    const noted = (note: string) => ({
      reattached: true,
      child: { pid: 42, attachResult: { launchNote: note } }
    })
    const noRead = async () => {
      throw new Error('no command line read')
    }
    const full = { fullAccess: true }
    const fullChoice = { permissionMode: 'full-access' as const }

    // Env-granted relay stays full-access on both Full access and Ask (forcing restart on Ask).
    expect(
      await keptAcpLaunchPermission(
        DSH_LAUNCH_SPEC,
        noted('full-access-env tools=t'),
        full,
        fullChoice,
        noRead
      )
    ).toMatchObject({ permission: 'full-access', launchArgsGrantFullAccess: true })
    expect(
      await keptAcpLaunchPermission(
        DSH_LAUNCH_SPEC,
        noted('full-access-env tools=t'),
        chat,
        ask,
        noRead
      )
    ).toMatchObject({ permission: 'full-access', launchArgsGrantFullAccess: true })

    // Noted Ask, legacy pre-change `full-access`, and unannotated relays stay Ask and force restart on Full access.
    for (const relay of [noted('ask tools=t'), noted('full-access tools=t'), kept]) {
      expect(
        await keptAcpLaunchPermission(DSH_LAUNCH_SPEC, relay, chat, ask, noRead)
      ).toMatchObject({ permission: 'ask', launchArgsGrantFullAccess: false })
      expect(
        await keptAcpLaunchPermission(DSH_LAUNCH_SPEC, relay, full, fullChoice, noRead)
      ).toMatchObject({ permission: 'ask', launchArgsGrantFullAccess: false })
    }

    // Rollback safety: env-granted relays use a distinct agent tag that older builds will not reuse under Ask.
    const dshFull = acpRelayLaunchIdentity(DSH_LAUNCH_SPEC, { fullAccess: true, toolsKey: 't' })
    expect(dshFull.markers.agent).toBe('acp-env-grant:dsh')
    expect(dshFull.note).toBe('full-access-env tools=t account=null')
    expect(
      acpRelayLaunchIdentity(DSH_LAUNCH_SPEC, { fullAccess: false, toolsKey: 't' }).markers.agent
    ).toBe('acp:dsh')
    expect(
      acpRelayLaunchIdentity(ANTIGRAVITY_LAUNCH_SPEC, { fullAccess: true, toolsKey: 't' }).markers
        .agent
    ).toBe('acp:antigravity')

    registerAcpRelayAgent(DSH_LAUNCH_SPEC)
    expect(providerRelayAgentReattachable('acp:dsh')).toBe(true)
    expect(providerRelayAgentReattachable('acp-env-grant:dsh')).toBe(true)
    expect(providerRelayAgentOpensEnded('acp-env-grant:dsh')).toBe(true)
  })

  it('tracks kept Grok Auto relays separately from Ask and tags them rollback-safely', async () => {
    const noted = (note: string, initializeLine?: string) => ({
      reattached: true,
      child: {
        pid: 42,
        attachResult: { launchNote: note },
        ...(initializeLine === undefined ? {} : { initializeLine })
      }
    })
    const initLine = (result: Record<string, unknown>) =>
      JSON.stringify({ jsonrpc: '2.0', id: 1, result })
    const noRead = async () => {
      throw new Error('no command line read')
    }

    // A kept Grok Auto relay with a confirmed launch note reports Auto even when the chat now wants Ask or Full access.
    for (const [launch, wanted] of [
      [{ fullAccess: false }, { permissionMode: 'ask' as const }],
      [{ fullAccess: true }, { permissionMode: 'full-access' as const }],
      [{ fullAccess: false }, { permissionMode: 'auto' as const }]
    ] as const) {
      expect(
        await keptAcpLaunchPermission(
          GROK_LAUNCH_SPEC,
          noted('auto tools=t'),
          launch,
          wanted,
          noRead
        )
      ).toMatchObject({ permission: 'auto', launchArgsGrantFullAccess: false })
    }

    // An unconfirmed Auto launch note restores Auto only when kept initialize confirmed 2.0.25+;
    // after a first-start unknown-version fallback to Ask, reattach must keep Ask without restoring Auto.
    const unconfirmedFallback = noted(
      'auto-pending tools=t',
      initLine({ protocolVersion: 1, agentCapabilities: { loadSession: true } })
    )
    expect(
      await keptAcpLaunchPermission(
        GROK_LAUNCH_SPEC,
        unconfirmedFallback,
        { fullAccess: false },
        { permissionMode: 'ask' },
        noRead
      )
    ).toMatchObject({ permission: 'ask', launchArgsGrantFullAccess: false })
    expect(
      await keptAcpLaunchPermission(
        GROK_LAUNCH_SPEC,
        unconfirmedFallback,
        { fullAccess: false },
        { permissionMode: 'auto' },
        noRead
      )
    ).toMatchObject({ permission: 'ask', launchArgsGrantFullAccess: false })
    expect(
      await keptAcpLaunchPermission(
        GROK_LAUNCH_SPEC,
        noted(
          'auto-pending tools=t',
          initLine({ protocolVersion: 1, _meta: { agentVersion: '2.0.24' } })
        ),
        { fullAccess: false },
        { permissionMode: 'ask' },
        noRead
      )
    ).toMatchObject({ permission: 'ask', launchArgsGrantFullAccess: false })
    for (const confirmedInit of [
      initLine({ protocolVersion: 1, _meta: { agentVersion: '2.0.31' } }),
      initLine({ protocolVersion: 1, agentInfo: { name: 'grok', version: '2.0.31' } })
    ]) {
      for (const [launch, wanted] of [
        [{ fullAccess: false }, { permissionMode: 'ask' as const }],
        [{ fullAccess: true }, { permissionMode: 'full-access' as const }],
        [{ fullAccess: false }, { permissionMode: 'auto' as const }]
      ] as const) {
        expect(
          await keptAcpLaunchPermission(
            GROK_LAUNCH_SPEC,
            noted('auto-pending tools=t', confirmedInit),
            launch,
            wanted,
            noRead
          )
        ).toMatchObject({ permission: 'auto', launchArgsGrantFullAccess: false })
      }
    }

    // A kept Grok own relay reports own under any wanted mode so switching to Ask/Full access/Auto reopens with explicit _meta.autoMode.
    for (const [launch, wanted] of [
      [{ fullAccess: false }, { permissionMode: 'own' as const }],
      [{ fullAccess: false }, { permissionMode: 'ask' as const }],
      [{ fullAccess: true }, { permissionMode: 'full-access' as const }],
      [{ fullAccess: false }, { permissionMode: 'auto' as const }]
    ] as const) {
      expect(
        await keptAcpLaunchPermission(
          GROK_LAUNCH_SPEC,
          noted('own tools=t'),
          launch,
          wanted,
          noRead
        )
      ).toMatchObject({ permission: 'own', launchArgsGrantFullAccess: false })
    }

    // A kept Ask or unannotated non-bypass Grok relay stays Ask when the chat now wants Auto or own.
    for (const wanted of [
      { permissionMode: 'auto' as const },
      { permissionMode: 'own' as const }
    ]) {
      expect(
        await keptAcpLaunchPermission(
          GROK_LAUNCH_SPEC,
          noted('ask tools=t'),
          { fullAccess: false },
          wanted,
          noRead
        )
      ).toMatchObject({ permission: 'ask', launchArgsGrantFullAccess: false })
    }
    expect(
      await keptAcpLaunchPermission(
        GROK_LAUNCH_SPEC,
        kept,
        { fullAccess: false },
        { permissionMode: 'auto' },
        async () => 'grok agent stdio'
      )
    ).toMatchObject({ permission: 'ask', launchArgsGrantFullAccess: false })

    // Rollback safety: Grok Auto and own relays use a distinct agent tag; only pre-launch confirmed versions write `auto`.
    const grokAutoConfirmed = acpRelayLaunchIdentity(
      GROK_LAUNCH_SPEC,
      { fullAccess: false, toolsKey: 't', version: '2.0.31' },
      undefined,
      'auto'
    )
    expect(grokAutoConfirmed.markers.agent).toBe('acp-auto:grok')
    expect(grokAutoConfirmed.note).toBe('auto tools=t account=null')
    const grokAutoPending = acpRelayLaunchIdentity(
      GROK_LAUNCH_SPEC,
      { fullAccess: false, toolsKey: 't' },
      undefined,
      'auto'
    )
    expect(grokAutoPending.markers.agent).toBe('acp-auto:grok')
    expect(grokAutoPending.note).toBe('auto-pending tools=t account=null')
    const grokOwn = acpRelayLaunchIdentity(
      GROK_LAUNCH_SPEC,
      { fullAccess: false, toolsKey: 't', version: '2.0.31' },
      undefined,
      'own'
    )
    expect(grokOwn.markers.agent).toBe('acp-auto:grok')
    expect(grokOwn.note).toBe('own tools=t account=null')
    expect(
      acpRelayLaunchIdentity(
        GROK_LAUNCH_SPEC,
        { fullAccess: false, toolsKey: 't' },
        undefined,
        'ask'
      ).markers.agent
    ).toBe('acp:grok')

    registerAcpRelayAgent(GROK_LAUNCH_SPEC)
    expect(providerRelayAgentReattachable('acp:grok')).toBe(true)
    expect(providerRelayAgentReattachable('acp-auto:grok')).toBe(true)
    expect(providerRelayAgentOpensEnded('acp-auto:grok')).toBe(true)
  })
})
