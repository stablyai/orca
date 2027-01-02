import { commitInputDecision } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { describe, expect, it, vi } from 'vitest'
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { StructuredAgentSessionAdmitFreshInput } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import type { codexTurnPermission } from './codex-structured-turn-permission'
import {
  admitCodexTurnPermission,
  codexEffectivePermissionMode,
  codexPermissionModeRefusedByPolicy
} from './codex-structured-turn-permission'
import { parseCodexManagedPermissionRequirements } from '../launch/codex-managed-permission-requirements'

describe('admitCodexTurnPermission', () => {
  /** Admits one send the chat asked to run in `chosen`; returns what turn/start would carry. */
  async function admit(
    session: Parameters<typeof admitCodexTurnPermission>[0],
    chosen: AgentChatPermissionChoice
  ) {
    const sent: { permission?: ReturnType<typeof codexTurnPermission>; mode?: unknown } = {}
    const write: Parameters<typeof admitCodexTurnPermission>[2] = (permission, _body, mode) => {
      Object.assign(sent, { permission, mode })
      return { response: Promise.resolve('started') }
    }
    const admitFreshInput: StructuredAgentSessionAdmitFreshInput = async (enqueue) =>
      commitInputDecision(enqueue(chosen, false))
    await expect(admitCodexTurnPermission(session, admitFreshInput, write)).resolves.toBe('started')
    return sent
  }

  it.each(['auto', 'full-access', 'own'] as const)(
    'starts a look-around’s turn asking when its chat chose %s',
    async (chosen) => {
      // No config reads: preparing Auto's sandbox would be a request this connection refuses.
      const request = vi.fn(() => Promise.reject(new Error('no request expected')))
      const session = {
        readOnly: 'look-around' as const,
        connection: { request },
        permissions: { acquiredMode: 'ask' as const, launchSandboxIntact: true, cwd: '/work' }
      }
      await expect(admit(session, chosen)).resolves.toEqual({
        permission: {
          approvalPolicy: 'on-request',
          approvalsReviewer: 'user',
          sandboxPolicy: { type: 'readOnly' }
        },
        mode: 'ask'
      })
      expect(request).not.toHaveBeenCalled()
    }
  )

  it('keeps an ordinary chat’s Full access', async () => {
    const session = {
      connection: { request: async () => ({}) },
      permissions: { acquiredMode: 'ask' as const, launchSandboxIntact: true, cwd: '/work' }
    }
    await expect(admit(session, 'full-access')).resolves.toEqual({
      permission: { approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } },
      mode: 'full-access'
    })
  })

  it('never sends disallowed auto or full-access overrides under managed configRequirements', async () => {
    const managedRequirements = parseCodexManagedPermissionRequirements({
      requirements: {
        allowedApprovalPolicies: ['on-request'],
        allowedSandboxModes: ['read-only', 'workspace-write'],
        allowedApprovalsReviewers: ['user']
      }
    })
    const request = vi.fn(() => Promise.reject(new Error('no auto sandbox probe expected')))
    const session = {
      connection: { request },
      permissions: {
        acquiredMode: 'ask' as const,
        launchSandboxIntact: true,
        cwd: '/work',
        managedRequirements
      }
    }
    await expect(admit(session, 'auto')).resolves.toEqual({
      permission: {
        approvalPolicy: 'on-request',
        approvalsReviewer: 'user',
        sandboxPolicy: { type: 'readOnly' }
      },
      mode: 'ask'
    })
    await expect(admit(session, 'full-access')).resolves.toEqual({
      permission: {
        approvalPolicy: 'on-request',
        approvalsReviewer: 'user',
        sandboxPolicy: { type: 'readOnly' }
      },
      mode: 'ask'
    })
    expect(request).not.toHaveBeenCalled()
    const refused = codexPermissionModeRefusedByPolicy(new Map([['s1', session]]))
    expect(refused('s1', 'auto')).toBe(true)
    expect(refused('s1', 'full-access')).toBe(true)
    expect(refused('s1', 'ask')).toBe(false)
    expect(refused('s1', 'own')).toBe(false)
    const effective = codexEffectivePermissionMode(new Map([['s1', session]]))
    expect(effective('s1', 'auto')).toBe('ask')
    expect(effective('s1', 'full-access')).toBe('ask')
    expect(effective('s1', 'ask')).toBe('ask')
    expect(effective('s1', 'own')).toBe('own')
    const readOnlyEffective = codexEffectivePermissionMode(
      new Map([['s1', { ...session, readOnly: 'look-around' as const }]])
    )
    expect(readOnlyEffective('s1', 'own')).toBe('ask')
  })

  it('omits turn permission overrides when managed requirements also disallow Ask', async () => {
    // Snake_case wire keys + granular object policy (neither on-request nor never is permitted).
    const managedRequirements = parseCodexManagedPermissionRequirements({
      requirements: {
        allowed_approval_policies: [{ granular: { sandbox_approval: true } }],
        allowed_sandbox_modes: ['workspace-write'],
        allowed_approvals_reviewers: ['User']
      }
    })
    const session = {
      connection: { request: async () => ({}) },
      permissions: {
        acquiredMode: 'own' as const,
        launchSandboxIntact: true,
        cwd: '/work',
        managedRequirements
      }
    }
    await expect(admit(session, 'auto')).resolves.toEqual({
      permission: {},
      mode: 'own'
    })
    await expect(admit(session, 'full-access')).resolves.toEqual({
      permission: {},
      mode: 'own'
    })
    const effective = codexEffectivePermissionMode(new Map([['s1', session]]))
    expect(effective('s1', 'auto')).toBe('own')
    expect(effective('s1', 'full-access')).toBe('own')
  })
})
