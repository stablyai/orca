import { ChevronDown, Home } from 'lucide-react'
import { defineFixture } from '@/component-fixtures/component-fixture'
import '@/components/native-chat/appearance/native-chat-appearance.css'
import { NativeChatComposerField } from '@/components/native-chat/composer/editor/NativeChatComposerField'
import { NativeChatQueuedMessageCard } from '@/components/native-chat/queue/NativeChatQueuedMessageCard'
import { NativeChatThreadGoalBanner } from '@/components/native-chat/session/goals/NativeChatThreadGoalBanner'
import { NotificationCardStack } from '@/components/notifications/NotificationCardStack'
import type { WorkspaceCleanupCandidate } from '../../../../../../shared/workspace-cleanup/workspace-cleanup'
import { WorkspaceCleanupRunCard } from './WorkspaceCleanupRunCard'
import './WorkspaceCleanupRunCardContent'
import { WorkspaceCleanupStatusChip } from './WorkspaceCleanupStatusChip'
import {
  useWorkspaceCleanupRunStore,
  type WorkspaceCleanupRun,
  type WorkspaceCleanupRunRow
} from './workspace-cleanup-run-store'

const noop = (): void => {}
const ime = {
  isComposing: () => false,
  ownsKeyDown: () => false,
  onCompositionEnd: () => undefined,
  reset: noop,
  setComposing: noop
}

function makeCandidate(index: number): WorkspaceCleanupCandidate {
  const name = `ws-${index}`
  return {
    worktreeId: `repo-1::/repo/${name}`,
    repoId: 'repo-1',
    repoName: 'orca',
    connectionId: null,
    displayName: name,
    branch: name,
    path: `/repo/${name}`,
    reasons: ['merged'],
    blockers: [],
    lastActivityAt: 0,
    localContext: {
      terminalTabCount: 0,
      cleanEditorTabCount: 0,
      browserTabCount: 0,
      diffCommentCount: 0,
      newestDiffCommentAt: null
    },
    git: {
      clean: true,
      upstreamAhead: 0,
      upstreamBehind: 0,
      checkedAt: 0
    },
    fingerprint: `fp-${index}`
  }
}

function makeRun(
  total: number,
  deleted: number,
  { running = true }: { running?: boolean } = {}
): WorkspaceCleanupRun {
  const rows: WorkspaceCleanupRunRow[] = Array.from({ length: total }, (_, index) => {
    const candidate = makeCandidate(index)
    const status =
      index < deleted
        ? 'deleted'
        : running
          ? index === deleted
            ? 'deleting'
            : 'waiting'
          : 'deleted'
    return {
      identity: candidate.worktreeId,
      candidate,
      status,
      failure: null,
      attempt: 1
    }
  })
  return { id: 1, rows }
}

function ChatInContext(): React.JSX.Element {
  return (
    // transform-gpu creates a containing block so fixed NotificationCardStack anchors to this frame.
    <div className="relative flex h-[420px] w-full transform-gpu flex-col overflow-hidden bg-chat-pane text-chat-foreground">
      {/* Chat messages area + jump button */}
      <div className="relative flex-1 overflow-hidden px-3 pt-4 sm:px-4">
        <div className="mx-auto max-w-(--chat-content-max-width) space-y-2 text-xs">
          <div className="text-muted-foreground">
            <span className="font-semibold text-foreground">You</span>{' '}
            <span className="text-[11px]">11:31 PM</span>
          </div>
          <p className="text-foreground">Clean up merged workspaces and run the test suite next.</p>
        </div>
        <button
          type="button"
          aria-label="Jump to bottom"
          className="absolute right-3 bottom-3 grid size-7 place-items-center rounded-lg border border-border bg-card text-muted-foreground shadow-xs sm:right-4"
        >
          <ChevronDown className="size-3.5" />
        </button>
      </div>

      {/* Goal banner */}
      <div className="shrink-0 bg-chat-pane px-3 pt-2 sm:px-4">
        <div className="mx-auto w-full max-w-(--chat-content-max-width)">
          <NativeChatThreadGoalBanner
            goal={{
              objective: 'Finish workspace cleanup and verify status bar chip',
              status: 'active',
              tokenBudget: null,
              tokensUsed: 0,
              timeUsedSeconds: 180,
              createdAt: 0,
              updatedAt: 0,
              checks: 0
            }}
            pending={false}
            hostChanges={false}
            sendUnavailable={false}
            isVisible
            runningTurn={null}
            onChange={noop}
          />
        </div>
      </div>

      {/* Queued message card */}
      <div className="@container shrink-0 bg-chat-pane px-3 pt-2 sm:px-4">
        <div className="mx-auto w-full max-w-(--chat-content-max-width)">
          <ul className="rounded-lg border border-border bg-card text-card-foreground">
            <NativeChatQueuedMessageCard
              card={{
                messageId: 'q-1',
                position: 0,
                text: 'Run tests after cleanup finishes',
                state: 'waiting',
                hold: 'turn'
              }}
              chatWorktreeId={null}
              showsSteerShortcut={false}
              agentWorking
              onSteer={noop}
              onDelete={noop}
            />
          </ul>
        </div>
      </div>

      {/* Docked composer */}
      <NativeChatComposerField
        draftScopeKey="fixture:cleanup-run-card"
        textareaRef={{ current: null }}
        draft=""
        disabled={false}
        hasPty
        canSend
        autocomplete={{ mode: 'none' }}
        mentionFiles={{ files: [], loading: false, failed: false }}
        activeSuggestion={0}
        notices={[]}
        imageAttachments={[]}
        sendButtonDisabled={false}
        isWorking={false}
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
        pickerListboxId="fixture-cleanup-picker"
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

      {/* Corner notification stack */}
      <NotificationCardStack>
        <WorkspaceCleanupRunCard />
      </NotificationCardStack>

      {/* Status bar */}
      <div
        data-orca-status-bar=""
        className="relative flex h-6 min-h-[24px] shrink-0 items-center gap-4 bg-background px-3.5 text-xs text-muted-foreground select-none"
      >
        <span className="inline-flex items-center gap-1 text-2xs tabular-nums">
          <Home className="size-3" />
          55
        </span>
        <span className="flex-1" />
        <WorkspaceCleanupStatusChip />
        <span className="text-2xs tabular-nums">87</span>
      </div>
    </div>
  )
}

const waitForCard = async (frame: HTMLElement): Promise<void> => {
  for (let i = 0; i < 40; i += 1) {
    if (frame.querySelector('[role="group"]')) {
      return
    }
    await new Promise((resolve) => window.setTimeout(resolve, 25))
  }
}

export const narrowExpanded = defineFixture({
  width: 360,
  setup: () => {
    useWorkspaceCleanupRunStore.setState({ run: makeRun(76, 24), minimized: false })
  },
  interact: waitForCard,
  render: () => <ChatInContext />
})

export const narrowMinimized = defineFixture({
  width: 360,
  setup: () => {
    useWorkspaceCleanupRunStore.setState({ run: makeRun(76, 24), minimized: true })
  },
  render: () => <ChatInContext />
})

export const narrowFinishedChip = defineFixture({
  width: 360,
  setup: () => {
    useWorkspaceCleanupRunStore.setState({
      run: makeRun(76, 76, { running: false }),
      minimized: true
    })
  },
  render: () => <ChatInContext />
})

export const narrowWorstCounts = defineFixture({
  width: 360,
  setup: () => {
    useWorkspaceCleanupRunStore.setState({ run: makeRun(999, 998), minimized: false })
  },
  interact: waitForCard,
  render: () => <ChatInContext />
})

export const narrowWorstCountsChip = defineFixture({
  width: 360,
  setup: () => {
    useWorkspaceCleanupRunStore.setState({ run: makeRun(999, 999), minimized: true })
  },
  render: () => <ChatInContext />
})

export const narrowSingleCount = defineFixture({
  width: 360,
  setup: () => {
    useWorkspaceCleanupRunStore.setState({ run: makeRun(1, 0), minimized: false })
  },
  interact: waitForCard,
  render: () => <ChatInContext />
})

export const narrowInteractiveMinimize = defineFixture({
  width: 360,
  setup: () => {
    useWorkspaceCleanupRunStore.setState({ run: makeRun(76, 24), minimized: false })
  },
  interact: async (frame) => {
    await waitForCard(frame)
    const chip = frame.querySelector<HTMLButtonElement>('[data-workspace-cleanup-chip]')
    if (!chip || chip.getAttribute('aria-pressed') !== 'true') {
      throw new Error('Status-bar chip should be visible and pressed while expanded')
    }
    chip.click()
    for (let i = 0; i < 40; i += 1) {
      if (!frame.querySelector('[role="group"]') && chip.getAttribute('aria-pressed') === 'false') {
        break
      }
      await new Promise((resolve) => window.setTimeout(resolve, 25))
    }
    if (frame.querySelector('[role="group"]') || chip.getAttribute('aria-pressed') !== 'false') {
      throw new Error('Chip click did not minimize card')
    }
    chip.click()
    await waitForCard(frame)
    if (chip.getAttribute('aria-pressed') !== 'true') {
      throw new Error('Chip click did not restore card')
    }
    const minimizeBtn = frame.querySelector<HTMLButtonElement>('button[aria-label="Minimize"]')
    if (!minimizeBtn) {
      throw new Error('Minimize button not found')
    }
    minimizeBtn.click()
    for (let i = 0; i < 40; i += 1) {
      if (!frame.querySelector('[role="group"]') && chip.getAttribute('aria-pressed') === 'false') {
        return
      }
      await new Promise((resolve) => window.setTimeout(resolve, 25))
    }
    throw new Error('Card did not minimize into status-bar chip')
  },
  render: () => <ChatInContext />
})

export const wideExpanded = defineFixture({
  width: 680,
  setup: () => {
    useWorkspaceCleanupRunStore.setState({ run: makeRun(76, 24), minimized: false })
  },
  interact: waitForCard,
  render: () => <ChatInContext />
})

export const wideMinimized = defineFixture({
  width: 680,
  setup: () => {
    useWorkspaceCleanupRunStore.setState({ run: makeRun(76, 24), minimized: true })
  },
  render: () => <ChatInContext />
})
