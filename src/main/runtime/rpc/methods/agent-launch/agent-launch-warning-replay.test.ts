import { describe, expect, it, vi } from 'vitest'
import type { AgentLaunchModeReceipt } from '../../../../../shared/agent-launch/contracts/agent-launch-intent'
import type { AgentSessionOperationRow } from '../../../../../shared/agent-session/lifecycle/operations/agent-session-operation-ledger'
import type { AgentLaunchParams } from '../../../../../shared/rpc-contract/agent-launch/agent-launch-params'
import { TerminalHostCapError } from '../../../../../shared/terminal/pty/lifecycle/terminal-host-cap-refusal'
import {
  NO_CREATE_WARNING,
  appendCreateWarningNote,
  createWarningFields,
  createWarningNote
} from '../../../../../shared/worktree/creation/create-warning-details'
import { readCreateWarningItems } from '../../../../../shared/worktree/creation/create-warning-details-schema'
import { openAgentLaunch } from '../../../../agent-launch/agent-launch-executor'
import {
  admitAndClaimAgentSessionOperationInto,
  settleAgentSessionOperationInto
} from '../../../agent-session/ownership/agent-session-operation-admission'
import { appendWorktreeTerminalFailure } from '../../../../ipc/worktrees/worktree-create-terminal-warning'
import type { RpcContext } from '../../core'
import { admitAgentLaunchOperation } from './agent-launch-replay'
import { agentLaunchWorkspaceFactory } from './agent-launch-worktree-creation'

vi.spyOn(console, 'warn').mockImplementation(() => {})

const issuedAt = 1_700_000_000_000

const terminalMode: AgentLaunchModeReceipt = {
  mode: 'terminal',
  preferred: 'terminal',
  reason: 'requested',
  detail: 'Requested.'
}

/** The host's ledger store, in memory, admitting and settling as the real store commands do. */
function ledger() {
  const state = { operations: new Map<string, AgentSessionOperationRow>() }
  return {
    admitAndClaimOperation: async (
      args: Parameters<typeof admitAndClaimAgentSessionOperationInto>[1]
    ) =>
      admitAndClaimAgentSessionOperationInto(
        state,
        args,
        (decision) =>
          decision.decision === 'admit' ||
          (decision.decision === 'replay' && decision.row.outcome.status === 'pending')
      ),
    recordOperationOutcome: async (args: Parameters<typeof settleAgentSessionOperationInto>[1]) =>
      settleAgentSessionOperationInto(state, args)
  }
}

describe('agent.launch create warnings', () => {
  it('join create, lineage and surface warnings in the executor and replay them bound', async () => {
    // The local create's startup failure, after an include-copy note, as the host builds it.
    const created = createWarningFields(
      appendWorktreeTerminalFailure(
        appendCreateWarningNote(NO_CREATE_WARNING, 'Copied 2 of 3 include paths.', (c, n) =>
          c ? `${c} Also ${n}` : n
        ),
        'startup',
        '/repo/wt',
        new TerminalHostCapError(2, 2),
        'claude'
      )
    )
    const store = ledger()
    const runtime = {
      showRepo: async () => ({ id: 'r1', path: '/repo', kind: 'git' }),
      createManagedWorktree: async () => ({
        worktree: { id: 'r1::/repo/wt', path: '/repo/wt' },
        warnings: [{ message: 'Parent workspace was not found.' }],
        ...created
      }),
      openAgentSessionRecordStore: async () => store,
      getTerminalHandleForPaneKey: () => null
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the factory and admission read only these members.
    const context = { runtime, caller: { kind: 'local-cli' } } as unknown as RpcContext
    const params = {
      agent: 'claude',
      target: { kind: 'create-worktree', create: { repo: 'id:r1', name: 'feature' } },
      operationId: `${issuedAt}-${'a'.repeat(32)}`
    } as const
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: admission reads the operation id and target kind.
    const launchParams = params as unknown as AgentLaunchParams & { operationId: string }

    const admitted = await admitAgentLaunchOperation(context, launchParams, 'fp', issuedAt + 1)
    expect(admitted.decision).toBe('execute')
    const opened = await openAgentLaunch({
      intent: { agent: 'claude', target: params.target },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a decided terminal launch reads no mode settings.
      runtime: {} as never,
      decidedMode: terminalMode,
      workspaces: agentLaunchWorkspaceFactory(context, 'claude'),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a decided terminal launch calls only createTerminalAgent.
      surfaces: {
        createTerminalAgent: async () => ({
          handle: 'term_2',
          ...createWarningFields(createWarningNote('Opened the terminal in the workspace root.'))
        })
      } as never
    })
    if (admitted.decision === 'execute') {
      await admitted.settle(opened.surface)
    }

    const replayed = await admitAgentLaunchOperation(context, launchParams, 'fp', issuedAt + 2)
    expect(replayed.decision).toBe('replay')
    const result = replayed.decision === 'replay' ? replayed.result : undefined
    expect(result?.warning).toBe(
      `${created.warning} Also parent workspace was not found. Also opened the terminal in the workspace root.`
    )
    expect(readCreateWarningItems(result)).toEqual([
      { kind: 'note', text: 'Copied 2 of 3 include paths.' },
      expect.objectContaining({
        kind: 'terminal_start_failed',
        cause: { kind: 'terminal_host_cap', inUse: 2, limit: 2 },
        agent: 'claude'
      }),
      { kind: 'note', text: 'Parent workspace was not found.' },
      { kind: 'note', text: 'Opened the terminal in the workspace root.' }
    ])
  })
})
