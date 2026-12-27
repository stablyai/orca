import { describe, expect, it } from 'vitest'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../antigravity/acp/antigravity-acp-launch-spec'
import { DSH_LAUNCH_SPEC } from '../../../dsh/dsh-acp-launch-spec'
import { MUSE_LAUNCH_SPEC } from '../../../muse/muse-acp-launch-spec'
import { AcpStructuredOptions } from '../../options/acp-structured-options'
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

  it('reports Muse Full access only when the kept launch disabled the sandbox', async () => {
    const full = { fullAccess: true }
    const fullChoice = { permissionMode: 'full-access' as const }
    const launch = acpRelayLaunchIdentity(MUSE_LAUNCH_SPEC, full)
    registerAcpRelayAgent(MUSE_LAUNCH_SPEC)
    expect(launch.markers.agent).toBe('acp-args-grant:muse')
    expect(providerRelayAgentReattachable(launch.markers.agent)).toBe(true)

    const options = new AcpStructuredOptions(MUSE_LAUNCH_SPEC.dialect)
    // Both processes can report allowAll, but only the new launch disabled the sandbox.
    options.adoptConfigOptions([
      {
        id: 'mode',
        category: 'mode',
        name: 'Permission mode',
        type: 'select',
        currentValue: 'allowAll',
        options: [{ value: 'allowAll', name: 'Full access' }]
      }
    ])
    const relay = (launchNote: string) => ({
      reattached: true,
      child: { pid: 42, attachResult: { launchNote } }
    })
    const legacy = await keptAcpLaunchPermission(
      MUSE_LAUNCH_SPEC,
      relay('full-access tools='),
      full,
      fullChoice
    )
    const current = await keptAcpLaunchPermission(MUSE_LAUNCH_SPEC, relay(launch.note), chat, ask)
    expect(legacy.launchArgsGrantFullAccess).toBe(false)
    expect(options.reportedPermissionMode(legacy.permissionModes)).toBeNull()
    expect(current.launchArgsGrantFullAccess).toBe(true)
    expect(options.reportedPermissionMode(current.permissionModes)).toBe('full-access')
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
})
