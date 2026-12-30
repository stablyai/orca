import { useEffect, useId, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { useAppStore } from '../../../store/index'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import type { CodexRestartNotice } from '@/store/terminals/terminal-contracts'
import {
  isInsideHiddenTree,
  shouldFocusMobileDriverAction
} from '../mobile-driver/mobile-driver-overlay-focus'
import {
  codexDestinationAccountKey,
  collectCodexBulkHostAttention,
  collectCodexBulkRestartGroup,
  evaluateCodexBulkRestartPlan,
  freezeCodexBulkRestartSnapshot,
  selectCodexBulkRestartPeerCount,
  type FrozenCodexBulkRestartSnapshot
} from './codex-bulk-restart-scope'
import {
  formatCodexBulkConfirmationDetail,
  queueValidatedCodexBulkRestarts,
  revalidateFrozenCodexBulkRestart
} from './codex-bulk-restart-execution'
import { pickRestartableCodexPanes, restartCodexPanes } from './codex-restart-foreground-check'
import { awaitsCodexRestartAnswer } from './codex-restart-notice-state'
import { CodexRestartingOverlay, forgetDismissedCodexPane } from './CodexRestartingOverlay'

export default function CodexRestartChip({
  isVisible = true,
  ptyId,
  onReturnFocus,
  shouldFocus = false
}: {
  isVisible?: boolean
  ptyId: string
  onReturnFocus: () => void
  shouldFocus?: boolean
}): React.JSX.Element | null {
  // Select by PTY in O(1) so split panes ignore unrelated map churn without per-pane workspace scans.
  const restartNotice = useAppStoreEntry('codexRestartNoticeByPtyId', ptyId)
  if (!restartNotice || restartNotice.dismissed) {
    return null
  }

  if (restartNotice.restartRequested) {
    return <CodexRestartingOverlay ptyId={ptyId} onReturnFocus={onReturnFocus} />
  }

  if (!awaitsCodexRestartAnswer(restartNotice)) {
    return null
  }

  const handleDismiss = (): void => {
    useAppStore.getState().dismissCodexRestartNotices([ptyId])
    onReturnFocus()
    forgetDismissedCodexPane(ptyId)
  }

  return (
    <LoudRestartOverlay
      isVisible={isVisible}
      ptyId={ptyId}
      restartNotice={restartNotice}
      shouldFocus={shouldFocus}
      onDismiss={handleDismiss}
    />
  )
}

function LoudRestartOverlay({
  isVisible,
  ptyId,
  restartNotice,
  shouldFocus,
  onDismiss
}: {
  isVisible: boolean
  ptyId: string
  restartNotice: CodexRestartNotice
  shouldFocus: boolean
  onDismiss: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const titleId = useId()
  const bodyId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const bulkCheckGenRef = useRef(0)
  const [confirmSnapshot, setConfirmSnapshot] = useState<FrozenCodexBulkRestartSnapshot | null>(
    null
  )
  const [checkingBulk, setCheckingBulk] = useState(false)

  // Primitive count from the shared memoized index so unrelated tab/status churn skips re-renders.
  const eligibleCount = useAppStore((state) => selectCodexBulkRestartPeerCount(state, ptyId))
  const canRestart = eligibleCount > 0
  const currentDestinationKey = codexDestinationAccountKey(restartNotice)
  const activeConfirmSnapshot =
    confirmSnapshot && confirmSnapshot.destinationKey === currentDestinationKey
      ? confirmSnapshot
      : null

  useEffect(() => {
    return () => {
      bulkCheckGenRef.current += 1
    }
  }, [])

  // Focus only if the user is not typing elsewhere. Focus the dialog, never Restart/Restart all, so Space/Enter cannot destroy an unchosen session (#10863).
  useEffect(() => {
    if (!isVisible || !shouldFocus) {
      return
    }
    const root = rootRef.current
    if (!root || isInsideHiddenTree(root)) {
      return
    }
    const paneScope = root.parentElement
    if (shouldFocusMobileDriverAction(document.activeElement, document.body, paneScope)) {
      root.focus()
    }
  }, [
    isVisible,
    ptyId,
    restartNotice.previousAccountLabel,
    restartNotice.nextAccountLabel,
    shouldFocus
  ])

  // Disabling the pressed button would drop focus, and Escape must keep working.
  const startForegroundCheck = (): void => {
    setCheckingBulk(true)
    rootRef.current?.focus()
  }

  const handleRestartCurrent = async (): Promise<void> => {
    bulkCheckGenRef.current += 1
    startForegroundCheck()
    await restartCodexPanes([ptyId])
    setCheckingBulk(false)
  }

  const queueRestartAll = async (snapshot: FrozenCodexBulkRestartSnapshot): Promise<void> => {
    startForegroundCheck()
    const free = new Set(await pickRestartableCodexPanes(snapshot.candidates.map((c) => c.ptyId)))
    setCheckingBulk(false)
    const state = useAppStore.getState()
    const checked = revalidateFrozenCodexBulkRestart(state, {
      ...snapshot,
      candidates: snapshot.candidates.filter((c) => free.has(c.ptyId))
    })
    if (checked.kind === 'renew-consent') {
      setConfirmSnapshot(checked.updatedSnapshot)
    } else if (checked.kind === 'ready') {
      queueValidatedCodexBulkRestarts(state, { ...snapshot, survivors: checked.survivors })
    }
  }

  const handleRequestRestartAll = (): void => {
    if (checkingBulk) {
      return
    }
    const state = useAppStore.getState()
    const group = collectCodexBulkRestartGroup(state, ptyId)
    if (!group || group.candidates.length === 0) {
      return
    }
    if (group.candidates.length === 1) {
      void handleRestartCurrent()
      return
    }
    const plan = evaluateCodexBulkRestartPlan(state, group)
    if (plan.requiresConfirmation) {
      setConfirmSnapshot(freezeCodexBulkRestartSnapshot(ptyId, plan))
      rootRef.current?.focus()
      return
    }
    const singleWorktreeId = group.candidates[0]?.worktreeId
    if (!singleWorktreeId) {
      return
    }
    const expectedDestinationKey = group.destinationKey
    const requestGen = ++bulkCheckGenRef.current
    setCheckingBulk(true)
    void collectCodexBulkHostAttention(state, singleWorktreeId).then((hostAttention) => {
      if (bulkCheckGenRef.current !== requestGen) {
        return
      }
      setCheckingBulk(false)
      const latestState = useAppStore.getState()
      const latestGroup = collectCodexBulkRestartGroup(latestState, ptyId)
      if (
        !latestGroup ||
        latestGroup.candidates.length === 0 ||
        latestGroup.destinationKey !== expectedDestinationKey
      ) {
        return
      }
      if (latestGroup.candidates.length === 1) {
        void handleRestartCurrent()
        return
      }
      const verifiedPlan = evaluateCodexBulkRestartPlan(latestState, latestGroup, hostAttention)
      const snapshot = freezeCodexBulkRestartSnapshot(ptyId, verifiedPlan)
      if (verifiedPlan.requiresConfirmation) {
        setConfirmSnapshot(snapshot)
        rootRef.current?.focus()
        return
      }
      void queueRestartAll(snapshot)
    })
  }

  const handleConfirmRestartAll = (): void => {
    if (!activeConfirmSnapshot) {
      return
    }
    const state = useAppStore.getState()
    const revalidated = revalidateFrozenCodexBulkRestart(state, activeConfirmSnapshot)
    if (revalidated.kind === 'empty') {
      setConfirmSnapshot(null)
      return
    }
    if (revalidated.kind === 'renew-consent') {
      setConfirmSnapshot(revalidated.updatedSnapshot)
      rootRef.current?.focus()
      return
    }
    setConfirmSnapshot(null)
    void queueRestartAll({ ...activeConfirmSnapshot, candidates: revalidated.survivors })
  }

  const handleDismissCurrent = (): void => {
    bulkCheckGenRef.current += 1
    setCheckingBulk(false)
    onDismiss()
  }

  const handleCancelConfirm = (): void => {
    setConfirmSnapshot(null)
    rootRef.current?.focus()
  }

  const accountTransitionTitle = `${restartNotice.previousAccountLabel} → ${restartNotice.nextAccountLabel}`
  const confirmDetail = activeConfirmSnapshot
    ? formatCodexBulkConfirmationDetail(activeConfirmSnapshot, t)
    : null

  const handleOverlayDismiss = (): void => {
    if (activeConfirmSnapshot) {
      handleCancelConfirm()
    } else {
      handleDismissCurrent()
    }
  }

  return (
    <div
      ref={rootRef}
      role="dialog"
      data-overlay-focus-scope="parent"
      // Allow programmatic focus while keeping Tab navigation on Keep old / Restart all / Restart.
      tabIndex={-1}
      aria-live="assertive"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      onMouseDown={(event) => {
        if (event.button === 0 && event.target === event.currentTarget) {
          handleOverlayDismiss()
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          handleOverlayDismiss()
        }
      }}
      className="absolute inset-0 z-50 flex items-center justify-center p-3 outline-none"
    >
      <div
        className={cn(
          'pointer-events-auto flex w-full max-w-[24.5rem] flex-col gap-3.5 rounded-lg border border-border bg-card p-4 text-card-foreground shadow-xs',
          !canRestart && 'scrollbar-sleek max-h-full overflow-y-auto'
        )}
      >
        {activeConfirmSnapshot ? (
          <>
            <div id={titleId} className="truncate text-sm font-semibold leading-5">
              {t('terminal.codexRestart.confirmTitle', 'Restart {{count}} Codex sessions?', {
                count: activeConfirmSnapshot.candidates.length,
                defaultValue_one: 'Restart {{count}} Codex session?'
              })}
            </div>
            <div id={bodyId} className="text-[13px] leading-5 text-muted-foreground">
              {confirmDetail}
            </div>
            <div className="flex items-center justify-end gap-1.5">
              <Button type="button" variant="ghost-muted" size="sm" onClick={handleCancelConfirm}>
                {t('terminal.codexRestart.cancel', 'Cancel')}
              </Button>
              <Button type="button" variant="default" size="sm" onClick={handleConfirmRestartAll}>
                {t('terminal.codexRestart.restartAllCount', 'Restart all ({{count}})', {
                  count: activeConfirmSnapshot.candidates.length
                })}
              </Button>
            </div>
          </>
        ) : (
          <>
            <div id={titleId} className="flex items-center gap-2 text-sm font-semibold leading-5">
              <RefreshCw className="size-4 shrink-0 text-foreground" aria-hidden="true" />
              <span className="truncate">
                {t('terminal.codexRestart.title', 'Codex account switched')}
              </span>
            </div>
            <div
              id={bodyId}
              className="flex flex-col gap-1.5 text-[13px] leading-5 text-muted-foreground"
            >
              <div title={accountTransitionTitle} className="truncate">
                {restartNotice.previousAccountLabel} →{' '}
                <span className="font-medium text-foreground">
                  {restartNotice.nextAccountLabel}
                </span>
              </div>
              {canRestart ? null : (
                <div>
                  {t(
                    'terminal.codexRestart.unavailable',
                    'Restart isn’t available here. To use the new account, open a new terminal and start Codex there. Choose {{keepOld}} to continue in this one.',
                    { keepOld: t('terminal.codexRestart.keepOld', 'Keep old') }
                  )}
                </div>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant={canRestart ? 'ghost-muted' : 'secondary'}
                size="sm"
                className={canRestart ? 'mr-auto' : 'ml-auto'}
                title={t('auto.components.CodexRestartChip.6133594b12', 'Keep old account')}
                onClick={handleDismissCurrent}
              >
                {t('terminal.codexRestart.keepOld', 'Keep old')}
              </Button>
              {eligibleCount >= 2 && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={checkingBulk}
                  onClick={handleRequestRestartAll}
                >
                  {t('terminal.codexRestart.restartAllCount', 'Restart all ({{count}})', {
                    count: eligibleCount
                  })}
                </Button>
              )}
              {canRestart && (
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  disabled={checkingBulk}
                  onClick={() => void handleRestartCurrent()}
                >
                  {t('auto.components.CodexRestartChip.c72a5fb234', 'Restart')}
                </Button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
