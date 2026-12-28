import { useState } from 'react'
import { CircleAlert, CircleCheck, Clock3, Download, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { appUpdateNotice } from '@/components/status-bar/attention/attention-update-notices'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { agentCliUpdateBusy } from '../../../../../shared/agent-launch/installation/agent-cli-update-runs'
import * as model from './sidebar-update-pill-model'

const PILL =
  'mx-2 mb-1.5 flex min-h-8 items-center gap-1.5 rounded-lg px-2 py-1 text-xs transition-colors'
const TRIG =
  'flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-sm text-left outline-none focus-visible:ring-1 focus-visible:ring-ring'

export function SidebarUpdatePill() {
  const t = useTranslate()
  const updateStatus = useAppStoreKey('updateStatus')
  const dismissedUpdateVersion = useAppStoreKey('dismissedUpdateVersion')
  const updateUserInitiatedCycle = useAppStoreKey('updateUserInitiatedCycle')
  const updateSettingsRun = useAppStoreKey('updateSettingsRun')
  const localCliBusy = useAppStoreKey('agentCliUpdates', (agentCliUpdates) => {
    const runs = agentCliUpdates.get('')?.runs
    return runs
      ? Object.values(runs).some((run) => agentCliUpdateBusy({ run: run ?? null }))
      : false
  })
  const [open, setOpen] = useState(false)

  const v = model.deriveSidebarUpdatePillView(
    { updateStatus, dismissedUpdateVersion, updateUserInitiatedCycle, updateSettingsRun },
    { t, localCliBusy }
  )
  // Latch the last visible view so the collapse animation keeps its pill while gliding closed.
  const [lastView, setLastView] = useState(v)
  if (v && v !== lastView) {
    setLastView(v)
  }
  const displayView = v ?? lastView

  const openCard = () => {
    setOpen(false)
    useAppStore.getState().setUpdateCardCollapsed(false)
  }
  const runApp = () => {
    if (!v) {
      return
    }
    const s = updateStatus
    const err = v.appKind === 'fail' && s.state === 'error' ? s : null
    const card =
      s.state === 'downloaded' &&
      (s.requiredByTeam || s.requiredByOrca || s.installOnQuit || s.teamRestart)
    if (v.appKind === 'avail' || (err?.failurePhase === 'download' && err.retryable !== false)) {
      // A run started here reports its failure here, even after a Settings attempt.
      appStoreActions.setUpdateStartedInSettings(false)
      void window.api.updater.download()
    } else if (
      (v.appKind === 'ready' || err?.retryAction === 'install') &&
      !v.localCliBusy &&
      !card
    ) {
      setOpen(false)
      appStoreActions.setUpdateStartedInSettings(false)
      void window.api.updater.quitAndInstall()
    } else {
      openCard()
    }
  }
  const onPrimary = () => {
    if (!v) {
      return
    }
    const k = v.action?.kind
    if (k === 'restart' || (k === 'update' && v.appKind === 'avail')) {
      runApp()
    } else if (k === 'retry' && v.appKind === 'fail') {
      const err = updateStatus.state === 'error' ? updateStatus : null
      if (!(err?.retryAction === 'install' && v.localCliBusy)) {
        runApp()
      }
    }
  }
  const onDismiss = () => {
    setOpen(false)
    if (v?.dismissAppVer) {
      const store = useAppStore.getState()
      store.dismissUpdate(v.dismissAppVer)
      if (updateStatus.state === 'downloaded' || updateStatus.state === 'error') {
        store.setUpdateCardCollapsed(true)
      }
    }
  }

  const notice = displayView ? appUpdateNotice(updateStatus, t) : null
  const [Icon, ic] =
    displayView?.phase === 'updating'
      ? [Loader2, 'animate-spin text-muted-foreground motion-reduce:animate-none']
      : displayView?.phase === 'failed'
        ? [CircleAlert, '']
        : displayView?.appKind === 'ready' || displayView?.appKind === 'ready-man'
          ? [CircleCheck, 'text-status-success']
          : displayView?.appKind === 'wait'
            ? [Clock3, 'text-status-warning-text']
            : [Download, 'text-muted-foreground']
  const tone =
    displayView?.phase === 'failed'
      ? 'bg-destructive/12 text-destructive hover:bg-destructive/18'
      : 'bg-worktree-sidebar-accent/70 text-worktree-sidebar-foreground hover:bg-worktree-sidebar-accent'
  const appMeta =
    displayView?.appVer && !['dl', 'prep', 'fail'].includes(displayView.appKind)
      ? `v${displayView.appVer}`
      : notice?.status
  const appBtn =
    displayView?.appKind === 'avail'
      ? t('agentCliUpdate.update', 'Update')
      : displayView?.appKind === 'ready'
        ? t('sidebarPill.restart', 'Restart')
        : t('sidebarPill.details', 'Details')

  return (
    <Collapse open={Boolean(v)} className="shrink-0">
      {displayView ? (
        <div>
          {v ? (
            <span role="status" className="sr-only">
              {v.phase === 'offer'
                ? ''
                : v.phase === 'updating'
                  ? t('agentCliUpdate.updating', 'Updating…')
                  : v.label}
            </span>
          ) : null}
          <Popover open={Boolean(v) && open} onOpenChange={setOpen}>
            <div
              data-sidebar-update-pill=""
              data-phase={displayView.phase}
              className={cn(PILL, tone)}
            >
              <PopoverTrigger asChild>
                <button
                  type="button"
                  title={displayView.title}
                  aria-label={displayView.title ?? displayView.label}
                  className={TRIG}
                >
                  <Icon className={cn('size-3.5 shrink-0', ic)} />
                  <span className="truncate font-medium">{displayView.label}</span>
                </button>
              </PopoverTrigger>
              {displayView.action && (
                <Button
                  type="button"
                  size="xs"
                  variant={displayView.phase === 'failed' ? 'destructive-chip' : 'outline'}
                  disabled={displayView.action.disabled}
                  onClick={onPrimary}
                >
                  {displayView.action.label}
                </Button>
              )}
            </div>
            <PopoverContent
              tone="panel"
              side="top"
              align="start"
              sideOffset={6}
              wheelScroll
              aria-label={t('statusBar.attention.updates', 'Updates')}
              className="flex w-80 max-w-[calc(100vw-1rem)] flex-col"
            >
              <div className="flex h-9 items-center gap-2 p-1 ps-3 pe-2">
                {notice?.icon ?? <Download className="size-3.5 shrink-0 text-muted-foreground" />}
                <button
                  type="button"
                  onClick={openCard}
                  className="truncate text-[13px] hover:underline"
                >
                  {t('statusBar.attention.orca', 'Orca')}
                </button>
                <span className="ms-auto flex shrink-0 items-center gap-1.5">
                  <span dir="ltr" className="text-2xs text-muted-foreground tabular-nums">
                    {appMeta}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={displayView.appKind === 'ready' && displayView.localCliBusy}
                    onClick={() =>
                      displayView.appKind === 'avail' || displayView.appKind === 'ready'
                        ? runApp()
                        : openCard()
                    }
                  >
                    {appBtn}
                  </Button>
                </span>
              </div>
              {displayView.canDismiss && (
                <div className="flex shrink-0 items-center justify-end bg-muted/30 px-2 py-1.5">
                  <Button type="button" variant="ghost-muted" size="xs" onClick={onDismiss}>
                    {t('updates.installOnQuit.later', 'Later')}
                  </Button>
                </div>
              )}
            </PopoverContent>
          </Popover>
        </div>
      ) : null}
    </Collapse>
  )
}
