import type { PermissionMode } from '@anthropic-ai/claude-agent-sdk'
import { describe, expect, it, vi } from 'vitest'
import { claudeAllowedPermissionMode } from './claude-full-access-refusal'
import { claimClaudeFullAccessRefusalNotice } from './claude-full-access-refusal-notice'
import { setClaudeAllowedPermissionMode } from './claude-permission-mode-ladder'
import { leaveClaudePlanModeOnApproval } from './claude-plan-approval-mode'

function autoSettingsRefusalError(): Error {
  return new Error('Cannot set permission mode to auto: auto mode disabled by settings', {
    cause: { errorCode: 'auto_mode_settings' }
  })
}

describe('Claude Approve for me settings fallback', () => {
  it('falls back to Ask on auto_mode_settings refusal, remembers autoDisabled, claims notice once, and exits Plan to Ask', async () => {
    const writes: PermissionMode[] = []
    const session: {
      launchIntent: { permissionMode: string }
      appliedInputOptions: Map<string, string>
      reportedOptions: { reportedPermissionMode?: string | null }
      autoDisabled?: boolean
      fullAccessRefusalNoticeId?: string
      fullAccessRefusalNotices?: { process: string; count: number }
      permissionModeRequests?: number
      permissionPick?: number
      connection: { setPermissionMode: (mode: PermissionMode) => Promise<void> }
    } = {
      launchIntent: { permissionMode: 'auto' },
      appliedInputOptions: new Map<string, string>(),
      reportedOptions: { reportedPermissionMode: 'ask' },
      connection: {
        setPermissionMode: async (mode) => {
          writes.push(mode)
          if (mode === 'auto') {
            throw autoSettingsRefusalError()
          }
        }
      }
    }

    const applied = await setClaudeAllowedPermissionMode(session, 'auto')
    expect(applied).toBe('default')
    expect(writes).toEqual(['auto', 'default'])
    expect(session.autoDisabled).toBe(true)

    const notice = claimClaudeFullAccessRefusalNotice(session)
    expect(notice?.id).toMatch(/:auto-settings:ask$/)
    expect(notice?.body).toMatchObject({
      kind: 'status',
      tone: 'warning',
      text: "Claude's settings turn off Approve for me (disableAutoMode), so Claude uses Ask for approval instead."
    })
    expect(claimClaudeFullAccessRefusalNotice(session)).toBeNull()

    expect(claudeAllowedPermissionMode(session, 'auto')).toBe('default')

    writes.length = 0
    expect(await setClaudeAllowedPermissionMode(session, 'auto')).toBe('default')
    expect(writes).toEqual(['default'])

    writes.length = 0
    session.reportedOptions.reportedPermissionMode = 'plan'
    session.appliedInputOptions.set('interactionMode', 'plan')
    leaveClaudePlanModeOnApproval(session, { toolName: 'ExitPlanMode' }, { behavior: 'allow' })
    await vi.waitFor(() => {
      expect(session.appliedInputOptions.get('buildPermissionMode')).toBe('default')
    })
    expect(writes).toEqual(['default'])
    expect(session.appliedInputOptions.get('interactionMode')).toBe('default')
  })
})
