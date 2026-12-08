// A kept ACP agent spawned under other read-only enforcement than its chat's launch is never handed
// a send, even one that would join work it still owes.
import { describe, expect, it } from 'vitest'
import { acpChildKeptLaunchOutgrown } from '../../session/acp-child-relay-open-work'
import { AcpPendingCalls } from '../../transport/acp-pending-calls'
import { acpKeptLaunchStale } from '../acp-kept-agent'
import { acpLaunchNote, keptAcpLaunchPermission } from '../acp-kept-launch-permission'
import { AcpKeptSession } from '../acp-kept-session'
import { AcpRelayTurns } from '../acp-relay-turns'

const launch = (readOnly?: 'worker-readonly') =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: staleness reads only these launch fields.
  ({ toolsKey: 'none', spec: { agent: 'gemini' }, ...(readOnly ? { readOnly } : {}) }) as never

function readyChat(readOnlyOwed: boolean) {
  const kept = new AcpKeptSession(
    {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal kept child stub.
      child: {
        kept: { at: () => [], drop: () => {} },
        replayAcked: () => true,
        attachResult: {}
      } as never,
      turns: new AcpRelayTurns(),
      freshOwed: true,
      readOnlyOwed
    },
    new AcpPendingCalls(() => undefined),
    () => {}
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal ready session stub.
  return {
    spec: { agent: 'gemini' },
    connection: { kept },
    turns: { running: false },
    lane: { openTurnId: null, translator: { idleWork: new Set() } }
  } as unknown as Parameters<typeof acpChildKeptLaunchOutgrown>[0]
}

describe('kept ACP agent under other read-only enforcement', () => {
  it('owes a fresh agent and holds sends while it owes work', async () => {
    const writable = acpLaunchNote(true, 'none', null)
    const readOnly = acpLaunchNote(false, 'none', 'worker-readonly')
    expect(acpKeptLaunchStale(launch('worker-readonly'), true, writable)).toBe(true)
    expect(acpKeptLaunchStale(launch(), true, readOnly)).toBe(true)
    expect(acpKeptLaunchStale(launch('worker-readonly'), true, readOnly)).toBe(false)
    expect(acpKeptLaunchStale(launch(), true, writable)).toBe(false)

    expect(await acpChildKeptLaunchOutgrown(readyChat(true), false, async () => true)).toBe(
      'pending'
    )
    expect(await acpChildKeptLaunchOutgrown(readyChat(false), false, async () => true)).toBe(false)
  })

  it('still reads the kept access from a note that names read-only enforcement', async () => {
    const spec = {
      permissionModeConfig: undefined,
      args: ({ fullAccess }: { fullAccess: boolean }) =>
        fullAccess ? ['agent', '--always-approve', 'stdio'] : ['agent', 'stdio']
    }
    const noted = (launchNote: string) => ({
      reattached: true,
      child: { pid: 42, attachResult: { launchNote } }
    })
    const unreadable = async () => undefined
    const ask = { permissionMode: 'ask' as const }
    const asked = acpLaunchNote(false, 'none', 'worker-readonly')
    expect(
      await keptAcpLaunchPermission(spec, noted(asked), { fullAccess: false }, ask, unreadable)
    ).toMatchObject({ permission: 'ask', launchArgsGrantFullAccess: false })
  })
})
