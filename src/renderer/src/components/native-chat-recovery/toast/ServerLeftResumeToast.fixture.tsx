import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { ResumeCandidate, ResumeFailure } from '../tree/native-chat-resume-on-restart-grouping'
import { resumeToastView } from './native-chat-resume-toast-view'
import { NativeChatResumeToast } from './NativeChatResumeToast'

const NOW = 1_800_000_000_000
const noop = (): void => {}
const PROMPTS = [
  'Fix the flaky Windows path test',
  'Tighten onboarding copy',
  'Add retry with backoff to the sync client and cover the offline case with an integration test',
  'Write release notes',
  'Trim unused dependencies'
]

function chat(index: number): ResumeCandidate {
  return {
    sessionId: `chat-${index}`,
    workspaceId: 'demo-workspace',
    agent: 'claude',
    trigger: 'update',
    latestPrompt: PROMPTS[index] ?? 'Untitled',
    recordedAt: NOW - (index + 1) * 7 * 60_000
  }
}

/** A server resumed its own agents after restarting; only the ones it did not bring back show. */
function serverLeft(failed: number, details = false, machineName = 'build-server-02') {
  const chats = PROMPTS.slice(0, failed + 2).map((_, index) => chat(index))
  const run = {
    startedAt: NOW,
    startedBy: 'launch' as const,
    entries: chats.map((candidate) => ({ candidate })),
    inFlight: false,
    continued: chats.map((candidate, index) => ({
      sessionId: candidate.sessionId,
      outcome: index < failed ? ('refused' as const) : ('continued' as const)
    }))
  }
  const failures = new Map(
    chats.slice(0, failed).map((candidate): [string, ResumeFailure] => [
      candidate.sessionId,
      {
        ...candidate,
        failedAt: NOW,
        outcome: 'refused',
        reason: 'agent_session_not_attached',
        retryable: true
      }
    ])
  )
  return defineFixture({
    width: 448,
    render: () => (
      <NativeChatResumeToast
        view={resumeToastView(run, [], failures, true)}
        machineName={machineName}
        listedAt={NOW}
        defaultExpanded={details}
        nameFor={(_sessionId, fallback) => fallback}
        onResume={noop}
        onRowAction={noop}
        onOpenSettings={noop}
        onClose={noop}
      />
    )
  })
}

export const one = serverLeft(1)
export const several = serverLeft(3)
export const severalDetails = serverLeft(3, true)
export const longMachineName = serverLeft(
  3,
  false,
  'gpu-training-node-17.research.internal.example.com'
)
