import { describe, expect, it } from 'vitest'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../antigravity/antigravity-acp-launch-spec'
import { acpPermissionModeRequiresAcquisition } from '../../options/acp-deferred-permission-mode'
import { AcpStructuredOptions } from '../../options/acp-structured-options'
import { keptAcpLaunchPermission } from '../acp-kept-launch-permission'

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

  it("reads the spawning app's note instead of the process table", async () => {
    const noted = (note: string) => ({
      reattached: true,
      child: { pid: 42, attachResult: { launchNote: note } }
    })
    const read = async () => {
      throw new Error('no command line read')
    }
    const granted = await keptAcpLaunchPermission(spec, noted('full-access'), chat, ask, read)
    expect(granted).toMatchObject({ permission: 'full-access', launchArgsGrantFullAccess: true })
    const asked = await keptAcpLaunchPermission(spec, noted('ask'), chat, ask, read)
    expect(asked).toMatchObject({ permission: 'ask', launchArgsGrantFullAccess: false })

    // Under `own`, a mismatch between the kept relay's flags and current settings forces a restart.
    const own = { permissionMode: 'own' as const }
    const staleAsk = await keptAcpLaunchPermission(spec, noted('ask'), { fullAccess: true }, own)
    expect(staleAsk).toMatchObject({ permission: 'ask', launchArgsGrantFullAccess: false })
    const staleFull = await keptAcpLaunchPermission(spec, noted('full-access'), chat, own)
    expect(staleFull).toMatchObject({ permission: 'full-access', launchArgsGrantFullAccess: true })
    const matchingOwn = await keptAcpLaunchPermission(
      spec,
      noted('full-access'),
      { fullAccess: true },
      own
    )
    expect(matchingOwn).toMatchObject({ permission: 'own', launchArgsGrantFullAccess: true })

    // A kept Antigravity relay launched without full access requires re-acquisition once `own` grants it.
    const agyOptions = new AcpStructuredOptions(ANTIGRAVITY_LAUNCH_SPEC.dialect)
    agyOptions.adoptConfigOptions([
      {
        id: 'mode',
        name: 'Mode',
        category: 'mode',
        type: 'select',
        currentValue: 'default',
        options: []
      }
    ])
    const agyStale = await keptAcpLaunchPermission(
      ANTIGRAVITY_LAUNCH_SPEC,
      noted('ask'),
      { fullAccess: true },
      own
    )
    const agyMatch = await keptAcpLaunchPermission(
      ANTIGRAVITY_LAUNCH_SPEC,
      noted('full-access'),
      { fullAccess: true },
      own
    )
    const sessionFor = (perm: typeof agyStale) => ({
      spec: ANTIGRAVITY_LAUNCH_SPEC,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: acpPermissionModeRequiresAcquisition reads only connection.kept.agentExited.
      connection: { kept: { agentExited: false } } as never,
      options: agyOptions,
      turns: { running: false },
      ...perm
    })
    expect(acpPermissionModeRequiresAcquisition(sessionFor(agyStale), 'own')).toBe(true)
    expect(acpPermissionModeRequiresAcquisition(sessionFor(agyMatch), 'own')).toBe(false)
  })
})
