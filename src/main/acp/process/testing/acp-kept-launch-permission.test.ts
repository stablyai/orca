import { describe, expect, it } from 'vitest'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../antigravity/acp/antigravity-acp-launch-spec'
import { DSH_LAUNCH_SPEC } from '../../../dsh/dsh-acp-launch-spec'
import { GAJAE_CODE_LAUNCH_SPEC } from '../../../gajae-code/gajae-code-acp-launch-spec'
import {
  providerRelayAgentOpensEnded,
  providerRelayAgentReattachable
} from '../../../provider-relay/provider-relay-agent-capabilities'
import { acpRelayLaunchIdentity } from '../acp-kept-agent'
import { keptAcpLaunchPermission } from '../acp-kept-launch-permission'
import { acpPermissionModeRequiresAcquisition } from '../../options/acp-deferred-permission-mode'
import { acpRunningPermission } from '../../options/acp-live-permission-mode'
import { registerAcpRelayAgent } from '../acp-relay-work-markers'

// As Grok: full access is only a launch argument.
const spec = {
  dialect: {},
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

  it.each([
    ['agent-settings tools=t', true, 'own'],
    ['ask tools=t', false, 'ask'],
    [undefined, true, 'own']
  ] as const)(
    'admits Ask sends only on a kept process pinned to Ask (%s)',
    async (launchNote, restart, reportedPermission) => {
      const facts = await keptAcpLaunchPermission(
        GAJAE_CODE_LAUNCH_SPEC,
        { reattached: true, child: { pid: 42, attachResult: { launchNote } } },
        chat,
        ask,
        async () => undefined
      )
      expect(facts.permission).toBe(reportedPermission)
      const session = {
        ...facts,
        spec: GAJAE_CODE_LAUNCH_SPEC,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: non-selector mode uses the kept launch facts only.
        connection: {} as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this launch does not have a live permission selector.
        options: {} as never,
        turns: { running: false }
      }
      expect(acpRunningPermission(session)).toBe(reportedPermission)
      expect(acpPermissionModeRequiresAcquisition(session, 'ask')).toBe(restart)
    }
  )

  it('requires replacement when a kept process pinned to Ask reattaches for own settings', async () => {
    const facts = await keptAcpLaunchPermission(
      GAJAE_CODE_LAUNCH_SPEC,
      { reattached: true, child: { pid: 42, attachResult: { launchNote: 'ask tools=t' } } },
      chat,
      { permissionMode: 'own' },
      async () => undefined
    )
    expect(facts).toMatchObject({ permission: 'ask', askPinned: true })
    const session = {
      ...facts,
      spec: GAJAE_CODE_LAUNCH_SPEC,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: non-selector mode uses the kept launch facts only.
      connection: {} as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this launch does not have a live permission selector.
      options: {} as never,
      turns: { running: false }
    }
    expect(acpRunningPermission(session)).toBe('ask')
    expect(acpPermissionModeRequiresAcquisition(session, 'own')).toBe(true)
  })

  it('uses the same fresh Ask pin for the relay note and initialization', async () => {
    const pinned = acpRelayLaunchIdentity(
      GAJAE_CODE_LAUNCH_SPEC,
      { fullAccess: false, toolsKey: 't' },
      undefined,
      'own',
      true
    )
    expect(pinned.note).toContain('ask tools=t')
    const unpinned = acpRelayLaunchIdentity(
      GAJAE_CODE_LAUNCH_SPEC,
      { fullAccess: false, toolsKey: 't' },
      undefined,
      'own',
      false
    )
    expect(unpinned.note).toContain('agent-settings tools=t')
    const facts = await keptAcpLaunchPermission(
      GAJAE_CODE_LAUNCH_SPEC,
      { reattached: false, freshAskPinned: true, child: { pid: 42 } },
      { fullAccess: false },
      { permissionMode: 'own' },
      async () => undefined
    )
    expect(facts.askPinned).toBe(true)
  })
})
