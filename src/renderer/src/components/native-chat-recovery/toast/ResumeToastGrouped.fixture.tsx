// The finished report with Details open: who needs the person, grouped, and the rest as one quiet line.
// Every bot, chat and prompt here is invented.
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { setRendererUiLanguage } from '@/i18n/i18n'
import type { Bot } from '../../../../../shared/bot-types'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { ResumeCandidate, ResumeFailure } from '../tree/native-chat-resume-on-restart-grouping'
import type { ResumeRun } from '../runs/native-chat-resume-run'
import { resumeToastView } from './native-chat-resume-toast-view'
import { NativeChatResumeToast } from './NativeChatResumeToast'

const NOW = 1_800_000_000_000
const noop = (): void => {}
const actions = {
  onResume: noop,
  onRowAction: noop,
  onOpenSettings: noop,
  onClose: noop,
  nameFor: (_sessionId: string, fallback: string) => fallback
}

/** The toaster's narrowest width (328 px) plus the frame's 16 px a side. */
const NARROWEST = 360
/** The toaster's usual 26rem (416 px) plus the frame's padding. */
const DEFAULT_WIDTH = 448

function bot(id: string, name: string, avatar: string): Bot {
  return {
    id,
    name,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    agent: 'claude',
    avatar,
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

const COPY_EDITOR = bot('copy-editor', 'Copy Editor', 'mascot:M1')
const RELEASE_SCOUT = bot('release-scout', 'Release Scout', 'mascot:M2')
const LONG_BOTS = [1, 2, 3].map((n) =>
  bot(`long-${n}`, `Customer Onboarding Research Assistant 0${n}`, `mascot:M${n + 2}`)
)

function chat(index: number, latestPrompt: string, owner?: Bot): ResumeCandidate {
  return {
    sessionId: `chat-${index}`,
    workspaceId: owner ? `folder:${owner.folderWorkspaceId}` : 'demo-workspace',
    agent: index % 2 === 0 ? 'claude' : 'codex',
    trigger: 'update',
    latestPrompt,
    recordedAt: NOW - (index + 1) * 7 * 60_000
  }
}

function failed(candidate: ResumeCandidate, reason = 'agent_session_not_attached'): ResumeFailure {
  return { ...candidate, failedAt: NOW, outcome: 'refused', reason, retryable: true }
}

function finishedRun(chats: readonly ResumeCandidate[]): ResumeRun {
  return {
    startedAt: NOW,
    startedBy: 'launch',
    entries: chats.map((candidate) => ({ candidate })),
    inFlight: false,
    continued: chats.map((candidate) => ({ sessionId: candidate.sessionId, outcome: 'continued' }))
  }
}

function botsByHome(bots: readonly Bot[]) {
  return (candidate: ResumeCandidate): Bot | null =>
    bots.find((entry) => candidate.workspaceId === `folder:${entry.folderWorkspaceId}`) ?? null
}

function report(
  width: number,
  chats: readonly ResumeCandidate[],
  failures: readonly ResumeFailure[],
  bots: readonly Bot[],
  local = true,
  language?: 'de' | 'ru'
) {
  return defineFixture({
    width,
    interact: language
      ? async () => {
          await setRendererUiLanguage(language)
          await new Promise((resolve) => setTimeout(resolve, 300))
        }
      : undefined,
    render: () => (
      <NativeChatResumeToast
        view={resumeToastView(
          finishedRun(chats),
          [],
          new Map(failures.map((failure) => [failure.sessionId, failure]))
        )}
        machineName={local ? undefined : 'build-server-02'}
        listedAt={NOW}
        defaultExpanded
        botFor={botsByHome(bots)}
        {...actions}
      />
    )
  })
}

const home = chat(0, 'Home', COPY_EDITOR)
const flaky = chat(1, 'Fix the flaky Windows path test')
const research = chat(2, 'Summarize the open research threads', RELEASE_SCOUT)
const copy = chat(3, 'Tighten onboarding copy')
const fourChats = [home, flaky, research, copy]
const twoFailed = [failed(home), failed(flaky)]

/** Two of four need the person: a bot's Home chat and a plain chat; two resumed. */
export const groupedNeedYou = report(NARROWEST, fourChats, twoFailed, [COPY_EDITOR, RELEASE_SCOUT])
export const groupedNeedYou416 = report(DEFAULT_WIDTH, fourChats, twoFailed, [
  COPY_EDITOR,
  RELEASE_SCOUT
])
/** A paired server's report: no Dismiss, so Open still ends each row. */
export const groupedNeedYouRemote = report(
  NARROWEST,
  fourChats,
  twoFailed,
  [COPY_EDITOR, RELEASE_SCOUT],
  false
)

const longChats = [
  chat(0, 'Investigate flaky checkout redirect after the payment provider timeout', LONG_BOTS[0]),
  chat(1, 'Interview notes from the enterprise pilot accounts', LONG_BOTS[1]),
  chat(2, 'Home', LONG_BOTS[2])
]
const longFailed = [failed(longChats[0]!), failed(longChats[1]!)]

/** Long titles and long bot names that differ only at the end. */
export const groupedLongNames = report(NARROWEST, longChats, longFailed, LONG_BOTS)
export const groupedLongNames416 = report(DEFAULT_WIDTH, longChats, longFailed, LONG_BOTS)

/** Nothing needs the person: Details still names each resumed agent and its bot. */
export const allResumedWithBots = report(
  NARROWEST,
  [home, flaky, research],
  [],
  [COPY_EDITOR, RELEASE_SCOUT]
)

/** Verbose locales at the narrowest width: the actions wrap, flush right, Open last. */
export const groupedNeedYouGerman = report(
  NARROWEST,
  fourChats,
  twoFailed,
  [COPY_EDITOR, RELEASE_SCOUT],
  true,
  'de'
)
export const groupedNeedYouRussian = report(
  NARROWEST,
  fourChats,
  twoFailed,
  [COPY_EDITOR, RELEASE_SCOUT],
  true,
  'ru'
)

/** A retry in flight: the retried chat is under Resuming, not Needs you; earlier results stay. */
export const groupedRetryInFlight = defineFixture({
  width: NARROWEST,
  render: () => (
    <NativeChatResumeToast
      view={resumeToastView(
        {
          startedAt: NOW,
          startedBy: 'user',
          entries: [{ candidate: home }],
          inFlight: true,
          resumedBefore: [research, copy]
        },
        [home, flaky],
        new Map([[flaky.sessionId, failed(flaky)]])
      )}
      listedAt={NOW}
      defaultExpanded
      botFor={botsByHome([COPY_EDITOR, RELEASE_SCOUT])}
      {...actions}
    />
  )
})

const fiveChats = [home, flaky, research, copy, chat(4, 'Audit focus order in the command palette')]

function SameCountTransitionHarness(): React.JSX.Element {
  const [stage, setStage] = useState<'offer' | 'allFailed' | 'oneRetrying'>('offer')
  const view =
    stage === 'offer'
      ? resumeToastView(null, fiveChats, new Map())
      : stage === 'allFailed'
        ? resumeToastView(
            finishedRun(fiveChats),
            [],
            new Map(fiveChats.map((entry) => [entry.sessionId, failed(entry)]))
          )
        : resumeToastView(
            {
              startedAt: NOW,
              startedBy: 'user',
              entries: [{ candidate: fiveChats[0]! }],
              inFlight: true
            },
            fiveChats,
            new Map(fiveChats.slice(1).map((entry) => [entry.sessionId, failed(entry)]))
          )
  return (
    <div className="space-y-2">
      <div className="flex gap-1">
        <Button
          variant="outline"
          size="xs"
          data-stage="offer"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setStage('offer')}
        >
          Offer (5)
        </Button>
        <Button
          variant="outline"
          size="xs"
          data-stage="allFailed"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setStage('allFailed')}
        >
          All failed (5)
        </Button>
        <Button
          variant="outline"
          size="xs"
          data-stage="oneRetrying"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setStage('oneRetrying')}
        >
          Retry first (5)
        </Button>
      </div>
      <NativeChatResumeToast
        view={view}
        listedAt={NOW}
        defaultExpanded
        botFor={botsByHome([COPY_EDITOR, RELEASE_SCOUT])}
        {...actions}
      />
    </div>
  )
}

/** Same-count transitions (5 rows throughout): crosses max-h-64 while open, keeping row identity and focus. */
export const groupedSameCountTransition = defineFixture({
  width: NARROWEST,
  render: () => <SameCountTransitionHarness />
})
