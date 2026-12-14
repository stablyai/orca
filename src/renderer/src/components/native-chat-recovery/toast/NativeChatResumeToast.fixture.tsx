import { setRendererUiLanguage } from '@/i18n/i18n'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { ResumeCandidate, ResumeFailure } from '../tree/native-chat-resume-on-restart-grouping'
import type { ResumeRun } from '../runs/native-chat-resume-run'
import { resumeToastView, type ResumeToastView } from './native-chat-resume-toast-view'
import { NativeChatResumeToast } from './NativeChatResumeToast'

const NOW = 1_800_000_000_000
const noop = (): void => {}
const actions = {
  onResume: noop,
  onOpen: noop,
  onClose: noop,
  nameFor: (_sessionId: string, fallback: string) => fallback
}

const PROMPTS = [
  'Refactor the settings sidebar so long section names wrap instead of clipping at narrow widths',
  'Fix the flaky Windows path test',
  'Tighten onboarding copy',
  'Add retry with backoff to the sync client and cover the offline case with an integration test',
  'Investigate memory growth in the terminal renderer after long sessions',
  'Write release notes',
  'Migrate the export job to the new queue',
  'Audit focus order in the command palette',
  'Draft the weekly status update',
  'Port the theme tokens to the mobile app',
  'Trim unused dependencies',
  'Profile startup on a cold cache'
]

function chat(index: number, trigger: ResumeCandidate['trigger'] = 'update'): ResumeCandidate {
  return {
    sessionId: `chat-${index}`,
    workspaceId: 'demo-workspace',
    agent: index % 2 === 0 ? 'claude' : 'codex',
    trigger,
    latestPrompt: PROMPTS[index % PROMPTS.length] ?? 'Untitled',
    recordedAt: NOW - (index + 1) * 7 * 60_000
  }
}

const twelve = PROMPTS.map((_, index) => chat(index))
const notAttached: ResumeFailure = {
  ...chat(0),
  failedAt: NOW,
  outcome: 'refused',
  reason: 'agent_session_not_attached',
  retryable: true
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

/** The toaster's narrowest width, min(26rem, 100vw - 2rem) = 328 px, plus the frame's 16 px padding a side. */
const NARROW = 360
/** The toast at its real 26rem (416 px). */
const WIDE = 448

type FixtureLanguage = 'de' | 'ru' | 'es' | 'fr' | 'ja' | 'ko' | 'pt' | 'tr' | 'zh' | 'zh-Hant'

function scene(
  view: () => ResumeToastView,
  {
    width = NARROW,
    open = false,
    language,
    machineName
  }: { width?: number; open?: boolean; language?: FixtureLanguage; machineName?: string } = {}
) {
  return defineFixture({
    width,
    render: () => (
      <NativeChatResumeToast
        view={view()}
        machineName={machineName}
        defaultExpanded={open}
        onDismissAll={noop}
        {...actions}
      />
    ),
    interact: language
      ? async () => {
          await setRendererUiLanguage(language)
          await new Promise((resolve) => setTimeout(resolve, 300))
        }
      : undefined
  })
}

function failure(candidate: ResumeCandidate, retryable: boolean): ResumeFailure {
  return { ...notAttached, ...candidate, retryable }
}

/** Twelve tried: three failed (one retryable) and one left waiting on an approval. */
const failedView = (): ResumeToastView =>
  resumeToastView(
    finishedRun(twelve.slice(0, 11)),
    [waitingOnApproval(11)],
    new Map(
      [failure(twelve[0]!, true), failure(twelve[1]!, false), failure(twelve[2]!, false)].map(
        (entry) => [entry.sessionId, entry]
      )
    )
  )
const offerView = (): ResumeToastView => resumeToastView(null, twelve.slice(0, 8), new Map())
const doneView = (): ResumeToastView =>
  resumeToastView(finishedRun(twelve.slice(0, 8)), [], new Map())
const resumingView = (): ResumeToastView =>
  resumeToastView(
    { ...finishedRun(twelve.slice(0, 3)), inFlight: true, continued: undefined },
    twelve.slice(0, 3),
    new Map()
  )

/** Launch auto-resume leaves an agent waiting on an approval for the person; nothing failed. */
function waitingOnApproval(index: number): ResumeCandidate {
  return {
    ...chat(index),
    activity: { state: 'blocked', prompts: [{ kind: 'approval', label: 'Run tests' }], tasks: [] }
  }
}

export const failed = scene(failedView)
export const failedOpen = scene(failedView, { open: true })
export const failedOpen416 = scene(failedView, { open: true, width: WIDE })
export const offer = scene(offerView)
export const offerOpen = scene(offerView, { open: true })
export const offerOpen416 = scene(offerView, { open: true, width: WIDE })
/** "Show all" hands keyboard focus to the first row it reveals. */
export const offerShowAll = defineFixture({
  ...scene(offerView, { open: true }),
  interact: (frame) => {
    const showAll = [...frame.querySelectorAll('button')].find((button) =>
      button.textContent?.startsWith('Show all')
    )
    showAll?.click()
    if (!document.activeElement?.textContent?.includes('Write release notes')) {
      throw new Error('Show all did not focus the first revealed row')
    }
  }
})
export const done = scene(doneView)
export const resuming = scene(resumingView)
export const resumingOpen = scene(resumingView, { open: true })
export const remoteOffer = scene(offerView, { machineName: 'build-server-02' })
export const remoteFailed = scene(failedView, { machineName: 'build-server-02' })

/** One agent: the title names it. */
export const oneResumed = scene(() =>
  resumeToastView(finishedRun(twelve.slice(0, 1)), [], new Map())
)
export const oneResuming = scene(() =>
  resumeToastView(
    { ...finishedRun(twelve.slice(0, 1)), inFlight: true, continued: undefined },
    twelve.slice(0, 1),
    new Map()
  )
)
export const oneFailedOpen = scene(
  () =>
    resumeToastView(
      finishedRun(twelve.slice(0, 1)),
      [],
      new Map([[notAttached.sessionId, notAttached]])
    ),
  { open: true }
)
export const leftForPersonOpen = scene(
  () => resumeToastView(finishedRun(twelve.slice(1, 3)), [waitingOnApproval(0)], new Map()),
  { open: true }
)

/** Refused without a failure record opens; a terminal worker's row cannot be opened. */
export const refusedAndTerminalOpen = scene(
  () => {
    const run = finishedRun(twelve.slice(0, 3))
    return resumeToastView(
      {
        ...run,
        continued: run.continued?.map((entry, index) =>
          index < 2 ? { ...entry, outcome: 'refused' as const } : entry
        ),
        entries: run.entries.map((entry, index) =>
          index === 1 ? { candidate: { ...entry.candidate, surface: 'terminal' as const } } : entry
        )
      },
      [twelve[0]!],
      new Map()
    )
  },
  { open: true }
)

// Every bundled locale at the narrowest width, for title fit. The failed title is English until its words are final.
const LANGUAGES: Record<string, FixtureLanguage> = {
  German: 'de',
  Russian: 'ru',
  Spanish: 'es',
  French: 'fr',
  Japanese: 'ja',
  Korean: 'ko',
  Portuguese: 'pt',
  Turkish: 'tr',
  Chinese: 'zh',
  ChineseTraditional: 'zh-Hant'
}
const byLanguage = (view: () => ResumeToastView, machineName?: string) =>
  Object.fromEntries(
    Object.entries(LANGUAGES).map(([name, language]) => [
      name,
      scene(view, { language, machineName })
    ])
  )
const offerIn = byLanguage(offerView, 'build-server-02')
const doneIn = byLanguage(doneView)
export const remoteOfferGerman = offerIn.German
export const remoteOfferRussian = offerIn.Russian
export const remoteOfferSpanish = offerIn.Spanish
export const remoteOfferFrench = offerIn.French
export const remoteOfferJapanese = offerIn.Japanese
export const remoteOfferKorean = offerIn.Korean
export const remoteOfferPortuguese = offerIn.Portuguese
export const remoteOfferTurkish = offerIn.Turkish
export const remoteOfferChinese = offerIn.Chinese
export const remoteOfferChineseTraditional = offerIn.ChineseTraditional
export const doneGerman = doneIn.German
export const doneRussian = doneIn.Russian
export const doneSpanish = doneIn.Spanish
export const doneFrench = doneIn.French
export const doneJapanese = doneIn.Japanese
export const doneKorean = doneIn.Korean
export const donePortuguese = doneIn.Portuguese
export const doneTurkish = doneIn.Turkish
export const doneChinese = doneIn.Chinese
export const doneChineseTraditional = doneIn.ChineseTraditional
