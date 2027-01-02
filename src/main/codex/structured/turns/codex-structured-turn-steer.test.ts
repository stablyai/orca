import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCodexDispatchEchoes } from './codex-structured-dispatch-echo'
import { createCodexTurnOpenWaits } from './codex-structured-turn-open-wait'
import type { CodexTurnHost } from './codex-structured-turn-contract'
import { CodexAppServerRequestError } from '../../app-server/codex-app-server-request-error'
import {
  commitInputDecision,
  StructuredAgentSessionInputNotAdmitted,
  type StructuredAgentSessionAdmitFreshInput
} from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { parseCodexManagedPermissionRequirements } from '../launch/codex-managed-permission-requirements'
import { steerCodexTurn } from './codex-structured-turn-steer'

vi.mock('./codex-structured-turn-permission', () => ({
  admitCodexTurnPermission: async (
    _host: unknown,
    _admit: unknown,
    write: (permission: Record<string, unknown>) => { response: Promise<unknown> }
  ) => write({}).response
}))

import { dispatchCodexTurn } from './codex-structured-turn-start'

const body = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'answer' }]
} satisfies Parameters<typeof dispatchCodexTurn>[1]['body']

function compactionRefusal(method: string): CodexAppServerRequestError {
  return new CodexAppServerRequestError(method, -32603, 'cannot steer a compact turn', undefined, {
    message: 'cannot steer a compact turn',
    codexErrorInfo: { activeTurnNotSteerable: { turnKind: 'compact' } }
  })
}

function compactingHost() {
  const activeTurnIds = new Set(['compact-turn'])
  const turnOpenWaits = createCodexTurnOpenWaits()
  const methods: string[] = []
  const request = vi.fn(async (method: string) => {
    methods.push(method)
    if (activeTurnIds.has('compact-turn')) {
      throw compactionRefusal(method)
    }
    return { turn: { id: 'next-turn' } }
  })
  const host: CodexTurnHost = {
    threadId: 'thread',
    options: new Map(),
    dispatchEchoes: createCodexDispatchEchoes(),
    connection: { request },
    activeTurnIds,
    turnOpenWaits
  }
  const endCompaction = (): void => {
    activeTurnIds.delete('compact-turn')
    turnOpenWaits.observe('thread', 'turn/completed', { turn: { id: 'compact-turn' } })
  }
  const exitChild = (): void => {
    turnOpenWaits.releaseAll()
    host.ended = true
  }
  return { host, methods, endCompaction, exitChild }
}

describe('sending while a Codex compaction turn runs', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('withdraws the send when Stop interrupts the compaction', async () => {
    const { host, methods, endCompaction } = compactingHost()
    const stop = new AbortController()
    const sent = dispatchCodexTurn(
      host,
      { body, clientMessageId: 'msg', sessionId: 'chat', signal: stop.signal },
      undefined
    )
    await vi.waitFor(() => expect(methods).toEqual(['turn/steer']))

    // Stop aborts handed-over sends before its interrupt ends the compaction turn.
    stop.abort()
    endCompaction()

    const withdrawn = await sent.catch((error: unknown) => error)
    expect(withdrawn).toBeInstanceOf(StructuredAgentSessionInputNotAdmitted)
    expect(withdrawn).toMatchObject({
      outcome: { state: 'rejected', rejection: { kind: 'cancelled' } }
    })
    expect(methods).toEqual(['turn/steer'])
  })

  it('withdraws the send when the child exits mid-compaction', async () => {
    const { host, methods, exitChild } = compactingHost()
    const sent = dispatchCodexTurn(
      host,
      { body, clientMessageId: 'msg', sessionId: 'chat', isCurrent: () => !host.ended },
      undefined
    )
    await vi.waitFor(() => expect(methods).toEqual(['turn/steer']))

    exitChild()

    const withdrawn = await sent.catch((error: unknown) => error)
    expect(withdrawn).toBeInstanceOf(StructuredAgentSessionInputNotAdmitted)
    expect(withdrawn).toMatchObject({
      outcome: { state: 'rejected', rejection: { kind: 'providerExited' } }
    })
    expect(methods).toEqual(['turn/steer'])
  })
})

describe('steering under managed configRequirements', () => {
  it('steers a running turn when saved auto/full-access resolves to running ask or own fallback', async () => {
    const steerWith = async (
      rawRequirements: unknown,
      acquiredMode: 'ask' | 'own',
      savedMode: 'auto' | 'full-access'
    ) => {
      const methods: string[] = []
      const host: CodexTurnHost = {
        threadId: 'thread',
        options: new Map(),
        dispatchEchoes: createCodexDispatchEchoes(),
        connection: {
          request: vi.fn(async (method: string) => {
            methods.push(method)
            return { turn: { id: 'active-turn' } }
          })
        },
        activeTurnIds: new Set(['active-turn']),
        turnOpenWaits: createCodexTurnOpenWaits(),
        permissions: {
          acquiredMode,
          launchSandboxIntact: true,
          cwd: '/work',
          managedRequirements: parseCodexManagedPermissionRequirements(rawRequirements)
        }
      }
      const admitFreshInput: StructuredAgentSessionAdmitFreshInput = async (enqueue) =>
        commitInputDecision(enqueue(savedMode, true, body))
      const result = await steerCodexTurn(host, 'active-turn', {
        clientMessageId: `msg-${acquiredMode}-${savedMode}`,
        liveTurnId: 'active-turn',
        body,
        admitFreshInput
      })
      return { result, methods }
    }

    const askFallback = {
      requirements: {
        allowedApprovalPolicies: ['on-request'],
        allowedSandboxModes: ['read-only', 'workspace-write'],
        allowedApprovalsReviewers: ['user']
      }
    }
    await expect(steerWith(askFallback, 'ask', 'auto')).resolves.toEqual({
      result: { turnId: 'active-turn', via: 'steer' },
      methods: ['turn/steer']
    })
    await expect(steerWith(askFallback, 'ask', 'full-access')).resolves.toEqual({
      result: { turnId: 'active-turn', via: 'steer' },
      methods: ['turn/steer']
    })

    const ownFallback = {
      requirements: {
        allowed_approval_policies: [{ granular: { sandbox_approval: true } }],
        allowed_sandbox_modes: ['workspace-write'],
        allowed_approvals_reviewers: ['User']
      }
    }
    await expect(steerWith(ownFallback, 'own', 'auto')).resolves.toEqual({
      result: { turnId: 'active-turn', via: 'steer' },
      methods: ['turn/steer']
    })
  })
})
