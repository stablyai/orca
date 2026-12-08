import { describe, expect, it } from 'vitest'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import type { Bot } from '../../../../../shared/bot-types'
import { resumeRowBot, resumeToastView } from './native-chat-resume-toast-view'
import type { ResumeCandidate, ResumeFailure } from '../tree/native-chat-resume-on-restart-grouping'
import type { ResumeRun } from '../runs/native-chat-resume-run'

const COPY_EDITOR: Bot = {
  id: 'copy-editor',
  name: 'Copy Editor',
  hostId: 'local',
  folder: 'ux',
  folderWorkspaceId: 'home-1',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: {
    needsPermission: true,
    taskComplete: true,
    couldNotFinish: true
  },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
}

describe('resumeRowBot', () => {
  it("names a bot's chats from its own host only, and never a terminal worker in its folder", () => {
    const chat = { workspaceId: 'folder:home-1' }
    expect(resumeRowBot([COPY_EDITOR], chat, 'local')?.name).toBe('Copy Editor')
    expect(resumeRowBot([COPY_EDITOR], chat, 'runtime:server-1')).toBeNull()
    expect(resumeRowBot([COPY_EDITOR], { ...chat, surface: 'terminal' }, 'local')).toBeNull()
    expect(
      resumeRowBot([COPY_EDITOR], { ...chat, executionHostId: 'ssh:box-1' }, 'local')
    ).toBeNull()
    const onServer = stampBotHost('runtime:server-1', COPY_EDITOR)
    expect(
      resumeRowBot([onServer], { ...chat, executionHostId: 'runtime:server-1' }, 'runtime:server-1')
        ?.name
    ).toBe('Copy Editor')
  })
})

describe('resumeToastView waitingApproval count', () => {
  const makeCandidate = (sessionId: string, kind?: 'approval' | 'question'): ResumeCandidate => ({
    sessionId,
    workspaceId: 'ws-1',
    agent: 'claude',
    trigger: 'update',
    latestPrompt: `Task ${sessionId}`,
    recordedAt: 1,
    ...(kind
      ? { activity: { state: 'blocked', prompts: [{ kind, label: 'Check' }], tasks: [] } }
      : {})
  })

  it('counts only non-failed approval-waiting chats in mixed finished runs', () => {
    const resumed = makeCandidate('resumed-1')
    const failedWithApproval = makeCandidate('failed-1', 'approval')
    const approval = makeCandidate('approval-1', 'approval')
    const question = makeCandidate('question-1', 'question')
    const failure: ResumeFailure = {
      ...failedWithApproval,
      failedAt: 2,
      outcome: 'refused',
      reason: 'agent_session_not_attached',
      retryable: true
    }
    const run: ResumeRun = {
      startedAt: 1,
      startedBy: 'launch',
      entries: [{ candidate: resumed }, { candidate: failedWithApproval }],
      inFlight: false,
      continued: [{ sessionId: resumed.sessionId, outcome: 'continued' }]
    }
    const view = resumeToastView(run, [approval, question], new Map([[failure.sessionId, failure]]))
    expect(view.counts).toEqual({
      resumed: 1,
      resuming: 0,
      needsYou: 3,
      failed: 1,
      waitingApproval: 1,
      total: 4
    })
  })
})
