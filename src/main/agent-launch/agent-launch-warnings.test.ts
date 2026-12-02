import { describe, expect, it } from 'vitest'
import { isAgentLaunchResult } from '../../shared/agent-launch/contracts/agent-launch-intent'
import {
  agentSessionOperationKey,
  isAgentSessionOperationRow,
  pendingAgentSessionOperationRow,
  settleAgentSessionOperation
} from '../../shared/agent-session/lifecycle/operations/agent-session-operation-ledger'
import { TerminalHostCapError } from '../../shared/terminal/pty/lifecycle/terminal-host-cap-refusal'
import {
  NO_CREATE_WARNING,
  appendCreateWarning,
  appendCreateWarningNote,
  createWarningFields,
  createWarningNote
} from '../../shared/worktree/creation/create-warning-details'
import { readCreateWarningItems } from '../../shared/worktree/creation/create-warning-details-schema'
import { launchWarningFields, workspaceCreateLaunchWarningFields } from './agent-launch-warnings'

const also = (current: string | undefined, next: string): string =>
  current ? `${current} Also ${next}` : next

describe('agent launch warnings', () => {
  it('joins create, lineage and surface warnings, and replays them from the ledger intact', () => {
    const create = createWarningFields(
      appendCreateWarning(
        appendCreateWarningNote(NO_CREATE_WARNING, 'Copied 2 of 3 include paths.', also),
        `failed to create the startup terminal for /repo/wt: ${new TerminalHostCapError(2, 2).message}`,
        {
          kind: 'terminal_start_failed',
          terminal: 'startup',
          cause: { kind: 'terminal_host_cap', inUse: 2, limit: 2 },
          detail: '',
          agent: 'claude'
        },
        also
      )
    )
    // The workspace factory: lineage notes after the create's own pair.
    const placed = workspaceCreateLaunchWarningFields({
      ...create,
      warnings: [{ message: 'Parent workspace was not found.' }, {}]
    })
    // The executor: the surface's warning after the workspace's.
    const joined = launchWarningFields(
      placed,
      createWarningFields(createWarningNote('Opened the terminal in the root.'))
    )
    expect(joined.warning).toBe(
      `${create.warning} Also parent workspace was not found. Also opened the terminal in the root.`
    )

    const operationId = `${'1'.repeat(13)}-${'a'.repeat(32)}`
    const pending = pendingAgentSessionOperationRow({
      callerKey: 'caller',
      operationId,
      fingerprint: 'fp',
      now: 1
    })
    const rows = settleAgentSessionOperation(
      new Map([[agentSessionOperationKey('caller', operationId), pending]]),
      {
        callerKey: 'caller',
        operationId,
        outcome: {
          status: 'succeeded',
          sessionId: '',
          launch: {
            outcome: { kind: 'terminal', handle: 'term_1' },
            worktreeId: 'repo::/repo/wt',
            receipt: { mode: 'terminal', preferred: 'terminal', reason: 'requested', detail: 'R.' },
            ...joined
          }
        }
      }
    )
    const replayed: unknown = JSON.parse(JSON.stringify([...rows.values()]))[0]
    expect(isAgentSessionOperationRow(replayed)).toBe(true)
    const launch =
      isAgentSessionOperationRow(replayed) && replayed.outcome.status === 'succeeded'
        ? replayed.outcome.launch
        : undefined
    expect(isAgentLaunchResult(launch)).toBe(true)
    expect(readCreateWarningItems(launch)?.map((item) => item.kind)).toEqual([
      'note',
      'terminal_start_failed',
      'note',
      'note'
    ])
  })

  it('drops all details when any joined part is untyped', () => {
    expect(
      launchWarningFields(createWarningFields(createWarningNote('Typed.')), {
        warning: 'Untyped surface text.'
      })
    ).toEqual({ warning: 'Typed. Also untyped surface text.' })
    expect(
      workspaceCreateLaunchWarningFields({
        warning: 'Older host text.',
        warnings: [{ message: 'Parent workspace was not found.' }]
      })
    ).toEqual({ warning: 'Older host text. Also parent workspace was not found.' })
  })
})
