import { setRendererUiLanguage } from '@/i18n/i18n'
import type { Bot } from '../../../../../shared/bot-types'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { ResumeCandidate, ResumeFailure } from '../tree/native-chat-resume-on-restart-grouping'
import type { ResumeRun } from '../runs/native-chat-resume-run'
import { resumeToastView } from './native-chat-resume-toast-view'
import { NativeChatResumeToast } from './NativeChatResumeToast'

type FixtureLanguage = 'en' | 'de' | 'ru' | 'es' | 'fr' | 'ja' | 'pt' | 'tr' | 'zh'

const NOW = 1_800_000_000_000
/** Frame pads 16px per side: 360 -> 328px toast, 448 -> 416px toast. */
const NARROW_328 = 360
const WIDE_416 = 448
const noop = (): void => {}
const actions = {
  onResume: noop,
  onRowAction: noop,
  onOpenSettings: noop,
  onClose: noop,
  nameFor: (_sessionId: string, fallback: string) => fallback
}

function demoBot(id: string, name: string): Bot {
  return {
    id,
    name,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `home-${id}`,
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1,
    updatedAt: 1
  }
}

const RELEASE_BOT = demoBot('release', 'Release Coordinator')
const DOCS_BOT = demoBot('docs', 'Docs Assistant')
const LONG_BOT_1 = demoBot('onboarding', 'Customer Onboarding Coordinator')
const LONG_BOT_2 = demoBot('sync', 'Documentation Sync Assistant')

function chat(index: number): ResumeCandidate {
  return {
    sessionId: `chat-${index}`,
    workspaceId: 'demo-workspace',
    agent: index % 2 === 0 ? 'claude' : 'codex',
    trigger: 'update',
    latestPrompt: `Task ${index}`,
    recordedAt: NOW - (index + 1) * 6 * 60_000
  }
}

function waitingOnApproval(index: number): ResumeCandidate {
  return {
    ...chat(index),
    activity: { state: 'blocked', prompts: [{ kind: 'approval', label: 'Run tests' }], tasks: [] }
  }
}

const twelve = Array.from({ length: 12 }, (_, index) => chat(index))

const notAttached: ResumeFailure = {
  ...chat(0),
  failedAt: NOW,
  outcome: 'refused',
  reason: 'agent_session_not_attached',
  retryable: true
}
const ownershipUnknown: ResumeFailure = {
  ...chat(1),
  failedAt: NOW,
  outcome: 'refused',
  reason: 'agent_session_ownership_unknown',
  retryable: true
}
const superseded: ResumeFailure = {
  ...chat(1),
  failedAt: NOW,
  outcome: 'refused',
  reason: 'agent_session_superseded',
  retryable: false
}

function finishedRun(
  chats: readonly ResumeCandidate[],
  startedBy: ResumeRun['startedBy']
): ResumeRun {
  return {
    startedAt: NOW,
    startedBy,
    entries: chats.map((candidate) => ({ candidate })),
    inFlight: false,
    continued: chats.map((candidate) => ({ sessionId: candidate.sessionId, outcome: 'continued' }))
  }
}

const SHORT_TITLES: Record<string, string> = {
  'chat-0': 'Home',
  'chat-1': 'Tighten keyboard focus order in settings',
  'chat-2': 'Run staging smoke suite',
  'chat-11': 'Confirm release checklist'
}
const LONG_TITLES: Record<string, string> = {
  'chat-0': 'Investigate intermittent websocket reconnect delay after sleep on remote build hosts',
  'chat-1': 'Verify keyboard focus ring clearance across every overflowing recovery list',
  'chat-2': 'Prepare staging deployment script and confirm environment variable checks',
  'chat-11': 'Approve production rollout and verify rollback runbook links'
}

function failedIn(
  language: FixtureLanguage,
  options: { width?: number; machineName?: string; longNames?: boolean } = {}
) {
  const { width = NARROW_328, machineName, longNames = false } = options
  const firstBot = longNames ? LONG_BOT_1 : RELEASE_BOT
  const secondBot = longNames ? LONG_BOT_2 : DOCS_BOT
  const runBase = finishedRun(twelve.slice(0, 11), machineName ? 'user' : 'launch')
  const run: ResumeRun = {
    ...runBase,
    continued: runBase.continued?.map((entry, index) =>
      !machineName && index === 2 ? { ...entry, outcome: 'refused' as const } : entry
    )
  }
  const secondFailure = machineName ? superseded : ownershipUnknown
  const failures = new Map<string, ResumeFailure>([
    [notAttached.sessionId, notAttached],
    [secondFailure.sessionId, secondFailure]
  ])
  return defineFixture({
    width,
    render: () => (
      <NativeChatResumeToast
        view={resumeToastView(run, [waitingOnApproval(11)], failures)}
        machineName={machineName}
        listedAt={NOW}
        defaultExpanded
        {...actions}
        nameFor={(sessionId, fallback) =>
          (longNames ? LONG_TITLES[sessionId] : SHORT_TITLES[sessionId]) ?? fallback
        }
        botFor={(candidate) =>
          candidate.sessionId === 'chat-0'
            ? firstBot
            : candidate.sessionId === 'chat-11'
              ? secondBot
              : null
        }
      />
    ),
    interact: async () => {
      await setRendererUiLanguage(language)
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
  })
}

function retryingIn(language: FixtureLanguage) {
  const inFlight: ResumeRun = {
    startedAt: NOW,
    startedBy: 'user',
    entries: [{ candidate: chat(1) }],
    inFlight: true,
    resumedBefore: twelve.slice(2, 12)
  }
  return defineFixture({
    width: NARROW_328,
    render: () => (
      <NativeChatResumeToast
        view={resumeToastView(inFlight, [chat(1)], new Map([[notAttached.sessionId, notAttached]]))}
        machineName="build-server-02"
        listedAt={NOW}
        defaultExpanded
        {...actions}
        nameFor={(sessionId, fallback) => SHORT_TITLES[sessionId] ?? fallback}
        botFor={(candidate) => (candidate.sessionId === 'chat-0' ? RELEASE_BOT : null)}
      />
    ),
    interact: async () => {
      await setRendererUiLanguage(language)
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
  })
}

function approvalIn(language: FixtureLanguage, machineName?: string) {
  return defineFixture({
    width: NARROW_328,
    render: () => (
      <NativeChatResumeToast
        view={resumeToastView(
          finishedRun(twelve.slice(1, 10), machineName ? 'user' : 'launch'),
          [waitingOnApproval(0)],
          new Map()
        )}
        machineName={machineName}
        listedAt={NOW}
        defaultExpanded
        {...actions}
        nameFor={(sessionId, fallback) => SHORT_TITLES[sessionId] ?? fallback}
        botFor={(candidate) => (candidate.sessionId === 'chat-0' ? RELEASE_BOT : null)}
      />
    ),
    interact: async () => {
      await setRendererUiLanguage(language)
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
  })
}

export const failedEn328 = failedIn('en')
export const failedJa328 = failedIn('ja')
export const failedEs328 = failedIn('es')
export const failedFr328 = failedIn('fr')
export const failedPt328 = failedIn('pt')
export const failedTr328 = failedIn('tr')
export const failedDe328 = failedIn('de')
export const failedRu328 = failedIn('ru')
export const failedZh328 = failedIn('zh')
export const remoteEn328 = failedIn('en', { machineName: 'build-server-02' })
export const remoteDe328 = failedIn('de', { machineName: 'build-server-02' })
export const remoteTr328 = failedIn('tr', { machineName: 'build-server-02' })
export const retryingEn328 = retryingIn('en')
export const retryingTr328 = retryingIn('tr')
export const approvalLocalEn328 = approvalIn('en')
export const approvalRemoteEn328 = approvalIn('en', 'build-server-02')
export const longNamesEn328 = failedIn('en', {
  machineName: 'eu-west-build-runner-02.internal',
  longNames: true
})
export const longNamesDe328 = failedIn('de', {
  machineName: 'eu-west-build-runner-02.internal',
  longNames: true
})
export const botCap416 = failedIn('en', { width: WIDE_416 })
