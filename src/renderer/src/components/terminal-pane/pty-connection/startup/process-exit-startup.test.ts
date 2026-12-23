import { describe, expect, it } from 'vitest'
import type { ColdRestoreAgentResumeStartup } from './fresh-spawn-types'
import { isColdRestoreStartup, paneResumeRecord } from './pane-resume-record'
import { toProcessExitStartup } from './process-exit-startup'

describe('toProcessExitStartup', () => {
  it('recognizes an unrecorded cold restore without launchConfig and preserves its resume metadata', () => {
    const startup: ColdRestoreAgentResumeStartup = {
      agent: 'antigravity',
      command: "agy '--conversation' 'conv-1'",
      env: { ORCA_AGENT_LAUNCH_TOKEN: 'tok-1' },
      resumeProviderSession: { key: 'conversation_id', id: 'conv-1' },
      resumeOrigin: 'saved',
      launchToken: 'tok-1',
      useLiveEntry: false,
      hasSleepingRecord: true,
      sleepingRecordEntry: null
    }
    expect(isColdRestoreStartup(startup)).toBe(true)
    const exitStartup = toProcessExitStartup(startup)
    expect(exitStartup).toMatchObject({
      command: "agy '--conversation' 'conv-1'",
      resumeProviderSession: { key: 'conversation_id', id: 'conv-1' },
      launchToken: 'tok-1',
      launchAgent: 'antigravity',
      showSessionRestoredBanner: true
    })
    expect('launchConfig' in (exitStartup ?? {})).toBe(false)
  })

  it('does not leak stale session.paneStartup.launchConfig onto an unrecorded cold restore record', () => {
    const startup: ColdRestoreAgentResumeStartup = {
      agent: 'antigravity',
      command: "agy '--conversation' 'conv-1'",
      resumeProviderSession: { key: 'conversation_id', id: 'conv-1' },
      resumeOrigin: 'saved',
      launchToken: 'tok-1',
      useLiveEntry: false,
      hasSleepingRecord: true,
      sleepingRecordEntry: null
    }
    type Session = Parameters<typeof paneResumeRecord>[0]
    const s = {
      cacheKey: 'tab-1:11111111-1111-4111-8111-111111111111',
      deps: { tabId: 'tab-1', worktreeId: 'wt-1' },
      paneStartup: {
        command: "codex '--yolo'",
        launchConfig: { agentCommand: 'codex --yolo', agentArgs: '--yolo', agentEnv: {} }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: paneResumeRecord reads only cacheKey, deps.tabId, deps.worktreeId, and paneStartup.
    const record = paneResumeRecord(s as unknown as Session, startup)
    expect(record?.agent).toBe('antigravity')
    expect(record?.launchConfig).toBeUndefined()
  })
})
