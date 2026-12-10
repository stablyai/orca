import { describe, expect, it } from 'vitest'
import { buildAgentResumeStartupPlan } from '../../../../../../../shared/agent-launch/startup/tui-agent-resume-startup'
import { tokenizeStartupCommand } from '../../../../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import type { WorkerResumeSession } from '../../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { reopenWorkerTerminal } from './worker-follow-up-placement'

describe('reopenWorkerTerminal Codex full-access preservation', () => {
  async function runReopen(session: WorkerResumeSession) {
    let capturedRequest:
      | Parameters<OrcaRuntimeService['resumeAgentSessionInWorkspace']>[1]
      | undefined
    const runtime: Pick<OrcaRuntimeService, 'resumeAgentSessionInWorkspace'> = {
      resumeAgentSessionInWorkspace: async (_worktreeId, request) => {
        capturedRequest = request
        return {
          ok: true,
          handle: 'term_reopened',
          paneKey: 'tab_1:leaf_1',
          ptyId: 'pty_1'
        }
      }
    }

    const reopened = await reopenWorkerTerminal(runtime, 'repo::wt', session, 'disp_2')
    expect(reopened).toEqual({ handle: 'term_reopened', chat: false, userOpened: false })
    expect(capturedRequest?.preserveRecordedPermissions).toBe(true)

    const plan = buildAgentResumeStartupPlan({
      agent: capturedRequest!.agent,
      providerSession: capturedRequest!.providerSession,
      cmdOverrides: {},
      platform: 'linux',
      shell: 'posix',
      ...capturedRequest!.launchConfig,
      preserveRecordedPermissions: capturedRequest!.preserveRecordedPermissions
    })
    const parsed = tokenizeStartupCommand(plan!.launchCommand, 'posix')
    expect(parsed.ok).toBe(true)
    return parsed.ok ? parsed.tokens : []
  }

  it('keeps --dangerously-bypass-approvals-and-sandbox when the Codex worker was started with full access', async () => {
    const tokens = await runReopen({
      agent: 'codex',
      providerSession: { key: 'session_id', id: 'thread-full' },
      captureHostId: 'local',
      launchConfig: {
        agentArgs: '--dangerously-bypass-approvals-and-sandbox',
        agentEnv: {}
      }
    })
    expect(tokens).toContain('--dangerously-bypass-approvals-and-sandbox')
    expect(tokens.slice(-2)).toEqual(['resume', 'thread-full'])
  })

  it('does not add --dangerously-bypass-approvals-and-sandbox when started without full access or with no launchConfig', async () => {
    for (const launchConfig of [undefined, { agentArgs: '', agentEnv: {} }]) {
      const tokens = await runReopen({
        agent: 'codex',
        providerSession: { key: 'session_id', id: 'thread-ask' },
        captureHostId: 'local',
        ...(launchConfig ? { launchConfig } : {})
      })
      expect(tokens).not.toContain('--dangerously-bypass-approvals-and-sandbox')
      expect(tokens.slice(-2)).toEqual(['resume', 'thread-ask'])
    }
  })
})
