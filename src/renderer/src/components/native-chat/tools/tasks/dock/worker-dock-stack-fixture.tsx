import { useRef, useState, type RefObject } from 'react'
import { NativeChatThreadGoalBanner } from '../../../session/goals/NativeChatThreadGoalBanner'
import { NativeChatFindBar } from '../../../viewport/find/NativeChatFindBar'
import { NativeChatBackgroundTasksStatus } from '../NativeChatBackgroundTasksStatus'
import type { WorkerDockRowView } from './WorkerDockRow'
import type { NativeChatComposerNotice } from '@/components/native-chat/composer/controls/native-chat-composer-notice'
import { NativeChatComposerField } from '../../../composer/editor/NativeChatComposerField'

// Dev-only: the worker tray, goal banner and find bar the dock stack fixtures share.
const SOURCE = 'fixture-stack'
const minutes = (count: number) => Date.now() - count * 60_000
const titles = [
  'GitHub sidebar feedback research across the open issues and the last two releases',
  'Fix app rail spacing',
  'Review PR #47379 and summarize what still blocks it'
]
export const running: WorkerDockRowView[] = titles.map((title, index) => ({
  kind: 'worker',
  id: `stack:${index}`,
  dispatchId: `ctx_stack_${index}`,
  source: SOURCE,
  name: 'claude',
  title,
  model: ['gpt-6.1-terra', 'claude-opus-5-5', 'gpt-6-astra'][index],
  state: 'running',
  changedAt: minutes(3 + index * 2),
  startedAt: minutes(3 + index * 2),
  reason: null,
  settlement: null,
  resultId: null,
  stoppable: true,
  ownerActionsAvailable: true
}))

const fail = (row: WorkerDockRowView, index: number): WorkerDockRowView => ({
  ...row,
  id: `stack:failed:${index}`,
  dispatchId: `ctx_stack_failed_${index}`,
  state: 'failed',
  reason: 'Typecheck failed',
  settlement: `settled:${index}`,
  resultId: `result:${index}`,
  stoppable: false
})
export const failedOnly = running.slice(0, 2).map(fail)
export const mixed = [...running, ...failedOnly]
export const many = Array.from({ length: 20 }, (_, index) => {
  const row = { ...running[index % 3], id: `stack:${index}`, dispatchId: `ctx_stack_${index}` }
  return index < 3 ? fail(row, index) : row
})

export const single = [
  {
    ...running[0],
    id: 'stack:single',
    title:
      'Remove the old-homes guard from the worktree creation path and add a regression test for symlinked homes'
  }
]
export const waiting = running.map((row) => ({ ...row, state: 'waiting' as const }))
export const done = running.map((row) => ({ ...row, state: 'idle' as const }))

export function Tray({ open, rows }: { open: boolean; rows: readonly WorkerDockRowView[] }) {
  const [expanded, setExpanded] = useState(open)
  return (
    <NativeChatBackgroundTasksStatus
      sessionId={SOURCE}
      tasks={[]}
      settledTasks={[]}
      supportsTaskStop
      offersStopAll
      stoppingTaskIds={new Set()}
      stoppingAll={false}
      indicatorActive
      isVisible
      expanded={expanded}
      onExpandedChange={setExpanded}
      onStop={() => {}}
      workerRows={new Map(rows.map((row) => [row.id, row]))}
      workerIdentities={rows}
      onWorkerAction={() => {}}
    />
  )
}

export const goal = (
  <NativeChatThreadGoalBanner
    goal={{
      objective: 'Ship the worker tray redesign with screenshots on the PR',
      status: 'active',
      tokenBudget: null,
      tokensUsed: 0,
      timeUsedSeconds: 240,
      createdAt: 0,
      updatedAt: 0,
      checks: 0
    }}
    pending={false}
    hostChanges={false}
    sendUnavailable={false}
    isVisible={false}
    runningTurn={null}
    onChange={() => {}}
  />
)

export function FindBar({
  rootRef: externalRootRef
}: {
  rootRef?: RefObject<HTMLDivElement | null>
} = {}) {
  const fallbackRootRef = useRef<HTMLDivElement>(null)
  const rootRef = externalRootRef ?? fallbackRootRef
  const barRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <NativeChatFindBar
      isVisible
      find={{
        isOpen: true,
        query: 'worker',
        setQuery: () => {},
        close: () => {},
        open: undefined,
        onKeyDownCapture: () => {},
        takeOpenFocus: () => false,
        rootRef,
        barRef,
        inputRef,
        revealMatch: () => {},
        revealRow: () => {}
      }}
    />
  )
}

const noop = () => {}
const noNotices: NativeChatComposerNotice[] = []
const ime = { isComposing: () => false, ownsKeyDown: () => false, reset: noop, setComposing: noop }

/** The real message box, so row edges are measured against what a chat draws. */
export function RealComposer({
  escapeStopArmed = false,
  notices = noNotices,
  sentDraft = ''
}: {
  escapeStopArmed?: boolean
  notices?: NativeChatComposerNotice[]
  /** A side question whose Send is still going out. */
  sentDraft?: string
}) {
  return (
    <div data-native-chat-composer-scope="fixture:dock-alignment">
      <NativeChatComposerField
        draftScopeKey="fixture:dock-alignment"
        textareaRef={{ current: null }}
        draft={sentDraft}
        disabled={false}
        hasPty
        canSend
        autocomplete={{ mode: 'none' }}
        mentionFiles={{ files: [], loading: false, failed: false }}
        activeSuggestion={0}
        notices={notices}
        imageAttachments={[]}
        sendButtonDisabled={sentDraft !== ''}
        sendPending={sentDraft !== ''}
        isWorking={escapeStopArmed}
        escapeStopArmed={escapeStopArmed}
        hasDraft={false}
        attachDisabled={false}
        dictationDisabled={false}
        isDictating={false}
        isDictationHoldMode={false}
        imeEnterGesture={ime}
        onDraftChange={noop}
        onTextareaSelect={noop}
        onKeyDown={noop}
        onImeSettled={noop}
        onPaste={noop}
        pickerListboxId="fixture-dock-alignment-picker"
        onChoosePickerItem={noop}
        onRetrySkills={noop}
        onChooseMentionFile={noop}
        onRemoveImageAttachment={noop}
        onAttach={noop}
        onDictationToggle={noop}
        onDictationHoldStart={noop}
        onDictationHoldEnd={noop}
        onSend={noop}
        sessionOptionsSurface={null}
        sessionOptionsSnapshot={[]}
      />
    </div>
  )
}
