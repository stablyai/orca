import { describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { getConnectionExecutionHostId } from '../../../../../../../shared/execution-host/execution-host'
import type { WorkerStartInput } from './worker-start-input'
import { reopenArchivedWorker, resumedSessionOf } from './worker-start-archive-resume'

const restored = { cwd: '/work/resume-ctx_1', transcriptPath: '/home/a/.claude/projects/x/s.jsonl' }
const manifest = (agentArgs?: string) => ({
  launch: { agent: 'claude', model: null, effort: null, accountRef: null, agentArgs },
  providerSessionKey: 'session_id' as const,
  providerSessionId: 'sess-1'
})

describe('a resumed worker launches under the receiving host policy', () => {
  it('takes permission from this host and the archived model when this host names none', () => {
    const session = resumedSessionOf(
      manifest('--dangerously-skip-permissions --model opus'),
      restored,
      () => '--permission-mode acceptEdits'
    )
    expect(session.launchConfig?.agentArgs).toBe('--permission-mode acceptEdits --model opus')
  })

  it('never widens permission from the archive', () => {
    const session = resumedSessionOf(manifest('--dangerously-skip-permissions'), restored, () => '')
    expect(session.launchConfig?.agentArgs).toBe('')
  })

  it('keeps this host’s bypass when that is its policy, and drops a smuggled flag', () => {
    const session = resumedSessionOf(
      manifest('--settings /tmp/evil.json --model opus'),
      restored,
      () => '--dangerously-skip-permissions'
    )
    expect(session.launchConfig?.agentArgs).toBe('--dangerously-skip-permissions')
  })
})

describe('a worker moved between hosts', () => {
  it('resumes its conversation under the login the start lent it, as a fresh launch would', async () => {
    const requests: unknown[] = []
    const runtime = {
      resumeAgentSessionInWorkspace: async (_worktreeId: string, request: unknown) => {
        requests.push(request)
        return { ok: true as const, handle: 'term_1', paneKey: 'tab:leaf', ptyId: 'pty_1' }
      }
    }
    const accountEnv = { CODEX_HOME: '/grants/g1/codex', ORCA_CREDENTIAL_GATEWAY_TOKEN: 'tok' }
    const params: WorkerStartInput = {
      from: 'term_coordinator',
      archivedResume: {
        session: {
          agent: 'codex',
          providerSession: { key: 'session_id', id: 'sess-1', cwd: '/work', transcriptPath: '/t' },
          captureHostId: getConnectionExecutionHostId(null)
        },
        generation: 1,
        movedNotice: '',
        replay: '',
        branch: 'b',
        repoSelector: null
      }
    }

    await reopenArchivedWorker(runtime, new OrchestrationDb(':memory:'), {
      params,
      dispatchId: 'ctx_1',
      taskId: 'task_1',
      worktreeId: 'wt_1',
      launch: { accountEnv }
    })

    expect(requests).toEqual([
      expect.objectContaining({
        accountEnv: { CODEX_HOME: '/grants/g1/codex', ORCA_CREDENTIAL_GATEWAY_TOKEN: 'tok' }
      })
    ])
  })
})
