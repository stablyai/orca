import { describe, expect, it, vi } from 'vitest'
import type { AgentChatPermissionChoice } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { StructuredAgentSessionAdmitFreshInput } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { admitCodexTurnPermission, codexTurnPermission } from './codex-structured-turn-permission'

describe('codexTurnPermission', () => {
  // A managed policy that allows only auto_review rejects an explicit `user` reviewer on turn/start.
  it('leaves the reviewer to Codex in Full access', () => {
    const connection = { request: async () => ({}) }
    expect(codexTurnPermission({ connection }, 'full-access')).toEqual({
      approvalPolicy: 'never',
      sandboxPolicy: { type: 'dangerFullAccess' }
    })
  })
})

describe('admitCodexTurnPermission', () => {
  /** Admits one send the chat asked to run in `chosen`; returns what turn/start would carry. */
  async function admit(
    session: Parameters<typeof admitCodexTurnPermission>[0],
    chosen: AgentChatPermissionChoice
  ) {
    const sent: { permission?: ReturnType<typeof codexTurnPermission>; mode?: unknown } = {}
    const write: Parameters<typeof admitCodexTurnPermission>[2] = (permission, _body, mode) => {
      Object.assign(sent, { permission, mode })
      return { kind: 'sent', response: Promise.resolve('started') }
    }
    const admitFreshInput: StructuredAgentSessionAdmitFreshInput = async (enqueue) =>
      enqueue(chosen, false)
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
})
