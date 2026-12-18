import { describe, expect, it } from 'vitest'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../antigravity/antigravity-acp-launch-spec'
import { DSH_LAUNCH_SPEC } from '../../../dsh/dsh-acp-launch-spec'
import { acpLaunchPermission } from '../../launch/acp-launch-permission-modes'
import { acpPermissionModeRequiresAcquisition } from '../../options/acp-deferred-permission-mode'
import { AcpStructuredOptions } from '../../options/acp-structured-options'
import { acpLaunchNote, keptAcpLaunchPermission } from '../acp-kept-launch-permission'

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

  it('tracks fullAccessEnv grants across fresh spawns, noted relays, and unannotated kept processes', async () => {
    const noted = (note: string) => ({
      reattached: true,
      child: { pid: 42, attachResult: { launchNote: note } }
    })
    const noCommandLineRead = async () => {
      throw new Error('no command line read')
    }

    expect(acpLaunchNote(true, 't', true)).toBe('full-access-env tools=t')
    expect(acpLaunchNote(true, 't')).toBe('full-access tools=t')
    expect(acpLaunchNote(false, 't', true)).toBe('ask tools=t')

    expect(acpLaunchPermission(DSH_LAUNCH_SPEC, true, 'full-access')).toMatchObject({
      permission: 'full-access',
      launchArgsGrantFullAccess: true
    })
    expect(acpLaunchPermission(DSH_LAUNCH_SPEC, false, 'ask')).toMatchObject({
      permission: 'ask',
      launchArgsGrantFullAccess: false
    })

    // Env-granted relay preserves full-access for both Full access and Ask chats (forcing restart for Ask).
    const keptEnvFullMatch = await keptAcpLaunchPermission(
      DSH_LAUNCH_SPEC,
      noted('full-access-env tools=t'),
      { fullAccess: true },
      { permissionMode: 'full-access' },
      noCommandLineRead
    )
    expect(keptEnvFullMatch).toMatchObject({
      permission: 'full-access',
      launchArgsGrantFullAccess: true
    })
    const keptEnvFullNowAsk = await keptAcpLaunchPermission(
      DSH_LAUNCH_SPEC,
      noted('full-access-env tools=t'),
      chat,
      ask,
      noCommandLineRead
    )
    expect(keptEnvFullNowAsk).toMatchObject({
      permission: 'full-access',
      launchArgsGrantFullAccess: true
    })

    // Noted Ask relay stays Ask when chat is Ask or moved to Full access (forcing restart for env grant).
    const keptAsk = await keptAcpLaunchPermission(
      DSH_LAUNCH_SPEC,
      noted('ask tools=t'),
      chat,
      ask,
      noCommandLineRead
    )
    expect(keptAsk).toMatchObject({ permission: 'ask', launchArgsGrantFullAccess: false })
    const keptAskNowFull = await keptAcpLaunchPermission(
      DSH_LAUNCH_SPEC,
      noted('ask tools=t'),
      { fullAccess: true },
      { permissionMode: 'full-access' },
      noCommandLineRead
    )
    expect(keptAskNowFull).toMatchObject({ permission: 'ask', launchArgsGrantFullAccess: false })

    // Unannotated kept DSH relay fails closed in both directions so neither mode skips restart.
    const unannotatedAsk = await keptAcpLaunchPermission(
      DSH_LAUNCH_SPEC,
      kept,
      chat,
      ask,
      noCommandLineRead
    )
    expect(unannotatedAsk).toMatchObject({
      permission: 'full-access',
      launchArgsGrantFullAccess: true
    })
    const unannotatedFull = await keptAcpLaunchPermission(
      DSH_LAUNCH_SPEC,
      kept,
      { fullAccess: true },
      { permissionMode: 'full-access' },
      noCommandLineRead
    )
    expect(unannotatedFull).toMatchObject({
      permission: 'ask',
      launchArgsGrantFullAccess: false
    })
  })

  it('forces a restart when reattaching in Full access to a legacy pre-change full-access DSH relay', async () => {
    const legacyRelay = {
      reattached: true,
      child: { pid: 42, attachResult: { launchNote: 'full-access tools=t' } }
    }
    const noCommandLineRead = async () => {
      throw new Error('no command line read')
    }
    const legacyPreChangeFull = await keptAcpLaunchPermission(
      DSH_LAUNCH_SPEC,
      legacyRelay,
      { fullAccess: true },
      { permissionMode: 'full-access' },
      noCommandLineRead
    )
    expect(legacyPreChangeFull).toMatchObject({
      permission: 'ask',
      launchArgsGrantFullAccess: false
    })
  })
})
