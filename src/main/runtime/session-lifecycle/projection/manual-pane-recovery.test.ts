import { expect, it } from 'vitest'
import { createPtyRecord } from '../../agent-senders/agent-sender-associations-test-fixture'
import type { WorktreeSleepResumeCapture } from '../../terminal/stop/worktree-sleep-resume-records'
import { retainManualResume } from './manual-pane-recovery'

it('a detached move saves the adapter conversation without unrelated PTY permissions', () => {
  const pty = createPtyRecord('pty', 'worktree', 'i')
  pty.launchConfig = { agentArgs: '--allow-all-tools', agentEnv: {} }
  const capture: WorktreeSleepResumeCapture = new Map([
    ['pty', { records: [], retiredPaneKeys: [] }]
  ])
  const paneKey = 'tab-a:22222222-2222-4222-8222-222222222222'
  expect(
    retainManualResume(capture, pty, paneKey, {
      agent: 'copilot',
      providerSession: { key: 'session_id', id: 'old' }
    })
  ).toBe(true)
  const record = capture.get('pty')?.records[0]
  expect(record?.providerSession.id).toBe('old')
  expect(record?.launchConfig).toBeUndefined()
})
