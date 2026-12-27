import { createFreshInputAdmission } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-fresh-input-admission'
import { admitStructuredAgentSessionInput } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { setAgentFullAccessPolicy } from '#shared/agent-launch/permissions/agent-full-access-policy'
import { describe, expect, it, vi } from 'vitest'
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { ClaudeSession } from '../structured/claude-structured-session-state'
import { claudeStructuredPermissionOptions } from '../structured/launch/claude-structured-permission-options'
import type { RelayedProviderChild } from '../../provider-relay/relayed-provider-child'
import {
  CLAUDE_RELAY_KEEP,
  claudeKeptLaunchOutgrown,
  claudeLaunchToolsKey,
  claudeRelayKeepFor,
  feedClaudeKeptModeLines
} from './claude-relay-kept-mode'
import {
  claudeLeavingPlanOnApproval,
  leaveClaudePlanModeOnApproval
} from '../structured/permissions/claude-plan-approval-mode'
import { pickClaudePermissionMode } from '../structured/permissions/claude-permission-picks'
import { requiresAcquisition, runningMode } from './claude-kept-permission'

const LAUNCHES: AgentChatPermissionChoice[] = ['own', 'ask', 'accept-edits', 'auto', 'full-access']
const MODES = ['default', 'acceptEdits', 'auto', 'bypassPermissions', 'plan']

/** The CLI arguments a launch choice puts on Claude's command line (the SDK's flag forms). */
function launchArgs(choice: AgentChatPermissionChoice): string[] {
  const options = claudeStructuredPermissionOptions(choice)
  const extra = Object.keys(options.extraArgs ?? {}).map((flag) => `--${flag}`)
  return options.permissionMode ? [...extra, `--permission-mode=${options.permissionMode}`] : extra
}

/** A reattach of an agent launched with `choice` whose settings default is `settings`, after the
 *  mode reports `reports`, as the daemon hands it back. */
function reattach(choice: AgentChatPermissionChoice, settings: string, reports: string[]) {
  const launched = claudeStructuredPermissionOptions(choice).permissionMode
  const init =
    choice === 'own' ? settings : choice === 'full-access' ? 'bypassPermissions' : launched
  const lines = [
    JSON.stringify({ type: 'system', subtype: 'init', permissionMode: init }),
    ...reports.map((mode) =>
      JSON.stringify({ type: 'system', subtype: 'status', status: null, permissionMode: mode })
    )
  ]
  const [initMarker, reportMarker] = CLAUDE_RELAY_KEEP.lines
  const kept = lines.map((_, index) => ({
    name: `l:${index === 0 ? initMarker : reportMarker}`,
    seq: index + 1
  }))
  // The daemon keeps only the latest line per marker.
  const latest = kept.filter((_, index) => index === 0 || index === kept.length - 1)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reader uses only attachResult and kept
  const child = {
    attachResult: { kept: latest, launchNote: claudeRelayKeepFor(launchArgs(choice)).note },
    kept: { lines: new Map(kept.map(({ seq }) => [seq, lines[seq - 1]])), drop: () => {} }
  } as unknown as RelayedProviderChild
  const mode = feedClaudeKeptModeLines(child, undefined)
  return { mode, current: reports.at(-1) ?? init }
}

function sequences(length: number): string[][] {
  return length === 0
    ? [[]]
    : sequences(length - 1).flatMap((head) => MODES.map((m) => [...head, m]))
}

describe('a kept Claude agent and "your Claude settings"', () => {
  it('keeps the agent only when it runs the mode its own settings gave it, else owes a fresh one', () => {
    for (const choice of LAUNCHES) {
      for (const settings of ['default', 'acceptEdits', 'bypassPermissions']) {
        for (const reports of [0, 1, 2].flatMap(sequences)) {
          for (const permissionPick of [undefined, 1]) {
            const { mode, current } = reattach(choice, settings, reports)
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only these fields
            const session = {
              connection: { kept: { ownSettings: mode.ownSettings } },
              permissionPick
            } as unknown as ClaudeSession
            const owed = requiresAcquisition(new Map([['s', session]]))('s', 'own')
            const matches = choice === 'own' && permissionPick === undefined && current === settings
            expect(
              owed === true,
              `${choice} ${settings} [${reports.join(',')}] ${String(permissionPick)}`
            ).toBe(!matches)
          }
        }
      }
    }
  })
})

it('keeps Ask in Plan until the team requires a confirmed downgrade', () => {
  let reported = 'plan'
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only permission observations and the relay marker are read
  const session = {
    connection: { kept: { ownSettings: true } },
    orderedPermissionMode: () => reported,
    appliedInputOptions: new Map([['buildPermissionMode', 'default']])
  } as unknown as ClaudeSession
  const needs = requiresAcquisition(new Map([['s', session]]))
  expect(needs('s', 'ask')).toBe(false)
  setAgentFullAccessPolicy(() => true)
  try {
    expect(needs('s', 'ask')).toBe(true)
    reported = 'bypassPermissions'
    expect(needs('s', 'ask')).toBe(true)
    reported = 'default'
    session.keptModeOwed = 'default'
    expect(needs('s', 'ask')).toBe(true)
    session.keptModeOwed = undefined
    expect(needs('s', 'ask')).toBe(false)
  } finally {
    setAgentFullAccessPolicy(() => false)
  }
})

it.each([false, true])(
  'an unsettled Plan exit invalidates only its own grant (newer pick: %s)',
  async (newer) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the kept relay and permission ladder are exercised.
    const session = {
      connection: {
        kept: {},
        setPermissionMode: async (mode: string) => {
          if (mode === 'bypassPermissions') {
            throw new Error('No answer')
          }
        }
      },
      launchIntent: { permissionMode: 'bypassPermissions' },
      orderedPermissionMode: () => 'plan',
      confirmedBuildPermissionMode: 'bypassPermissions',
      appliedInputOptions: new Map([['buildPermissionMode', 'bypassPermissions']])
    } as unknown as ClaudeSession
    const running = runningMode(new Map([['s', session]]))
    expect(running('s')).toBe('full-access')
    leaveClaudePlanModeOnApproval(session, { toolName: 'ExitPlanMode' }, { behavior: 'allow' })
    if (newer) {
      pickClaudePermissionMode(session, 'auto')
      session.confirmedBuildPermissionMode = 'auto'
      session.appliedInputOptions.set('buildPermissionMode', 'auto')
    }
    await vi.waitFor(() => expect(claudeLeavingPlanOnApproval(session)).toBe(false))
    expect(running('s')).toBe(newer ? 'auto' : 'ask')
    expect(session.appliedInputOptions.get('buildPermissionMode')).toBe(newer ? 'auto' : undefined)
  }
)

it('rechecks the confirmed Claude mode after the last validation and admits only safe input', async () => {
  type Args = Parameters<typeof createFreshInputAdmission>
  let blocked = false
  let reported = 'plan'
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the kept relay and ordered report participate in admission
  const session = {
    connection: { kept: { ownSettings: true } },
    orderedPermissionMode: () => reported
  } as unknown as ClaudeSession
  const requires = requiresAcquisition(new Map([['s', session]]))
  let own = false
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this steer has no tool, work or account changes
  const deps = {
    serialize: (_id: string, run: () => Promise<unknown>) => run(),
    adapter: { permissionModeRequiresAcquisition: requires },
    immediatePermission: () => (own && !blocked ? 'own' : 'ask')
  } as unknown as Args[0]
  const accepted: string[] = []
  const send = async (change: boolean) => {
    let checks = 0
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the submission id is read for a steer
    const submission = { clientMessageId: 'm' } as Args[2]
    const admission = createFreshInputAdmission(
      deps,
      's',
      submission,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: admission only consults the launch mode for a bound steer
      () => ({ permissionMode: 'own' }) as ReturnType<Args[3]>,
      async () => {
        if (++checks === 3 && change) {
          blocked = true
        }
      },
      async () => 'not-due'
    )
    await admitStructuredAgentSessionInput(
      (enqueue, signal, kind) =>
        admission(
          enqueue,
          signal,
          async () => {
            throw new Error('steer')
          },
          kind
        ),
      (mode) => {
        accepted.push(mode ?? 'missing')
      }
    )
  }
  setAgentFullAccessPolicy(() => blocked)
  try {
    await send(false)
    expect(accepted).toEqual(['ask'])
    own = true
    await expect(send(true)).rejects.toMatchObject({ reason: 'permission' })
    expect(accepted).toEqual(['ask'])
    reported = 'default'
    await send(false)
    expect(accepted).toEqual(['ask', 'ask'])
  } finally {
    setAgentFullAccessPolicy(() => false)
  }
})

describe("a kept Claude agent an earlier build let read every chat's attachments (#53896)", () => {
  it('is replaced only once idle with its replay acked, and its replacement stays', async () => {
    const toolsKey = await claudeLaunchToolsKey(undefined)
    let acked = false
    const outgrown = (launchNote: string | undefined) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only these fields
      const child = {
        attachResult: { launchNote },
        replayAcked: () => acked,
        settle: async () => {
          acked = true
        }
      } as unknown as RelayedProviderChild
      return claudeKeptLaunchOutgrown(child, {})
    }

    const earlier = await outgrown(`own-settings tools=${toolsKey} task-stops`)
    expect(await earlier(false, async () => true)).toBe(false)
    expect(acked).toBe(false)
    expect(await earlier(false, async () => false)).toBe(true)
    expect(acked).toBe(true)

    const replacement = await outgrown(claudeRelayKeepFor([], toolsKey, true).note)
    expect(await replacement(false, async () => false)).toBeUndefined()
  })
})
