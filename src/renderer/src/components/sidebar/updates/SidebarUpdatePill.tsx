import { useEffect, useId, useState } from 'react'
import { CircleAlert, CircleCheck, Clock3, Download, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { CollapsePresence } from '@/components/ui/collapse'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { appUpdateNotice } from '@/components/status-bar/attention/attention-update-notices'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { useAppStoreKey, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { agentCliUpdateBusy } from '#shared/agent-launch/installation/agent-cli-update-runs'
import * as model from './sidebar-update-pill-model'

const isLocalAgentCliBusy = (agentCliUpdates: AppState['agentCliUpdates']): boolean => {
  const runs = agentCliUpdates.get('')?.runs
  return runs ? Object.values(runs).some((run) => agentCliUpdateBusy({ run: run ?? null })) : false
}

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
  const updateCardCollapsed = useAppStoreKey('updateCardCollapsed')
  const [open, setOpen] = useState(false)
  // The pill mounts with an update already waiting; opening a frame later lets it grow in.
  const [entered, setEntered] = useState(false)
  useEffect(() => {
    const frame = requestAnimationFrame(() => setEntered(true))
    return () => cancelAnimationFrame(frame)
  }, [])

  const v = model.deriveSidebarUpdatePillView(
    {
      updateStatus,
      dismissedUpdateVersion,
      updateUserInitiatedCycle,
      updateSettingsRun,
      updateCardCollapsed
    },
    { t }
  )
  const localCliBusy = useAppStoreKeyWhen(
    v?.appKind === 'fail' &&
      updateStatus.state === 'error' &&
      updateStatus.retryAction === 'install',
    'agentCliUpdates',
    isLocalAgentCliBusy,
    false
  )
  const cliBusyId = useId()
  // The pill outlives its update, so an open popover must not return with the next one.
  if (!v && open) {
    setOpen(false)
  }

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
    if (v.appKind === 'avail' || (err?.failurePhase === 'download' && err.retryable !== false)) {
      // A run started here reports its failure here, even after a Settings attempt.
      appStoreActions.setUpdateStartedInSettings(false)
      void window.api.updater.download()
    } else if (err?.retryAction === 'install') {
      // Retry stays held during a CLI update; the open popover says why.
      setOpen(localCliBusy)
      if (localCliBusy) {
        return
      }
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
    if ((k === 'update' && v.appKind === 'avail') || (k === 'retry' && v.appKind === 'fail')) {
      runApp()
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

  const notice = v ? appUpdateNotice(updateStatus, t) : null
  const [Icon, ic] =
    v?.phase === 'updating'
      ? [Loader2, 'animate-spin text-muted-foreground motion-reduce:animate-none']
      : v?.phase === 'failed'
        ? [CircleAlert, '']
        : v?.appKind === 'ready-man'
          ? [CircleCheck, 'text-status-success']
          : v?.appKind === 'wait'
            ? [Clock3, 'text-status-warning-text']
            : [Download, 'text-muted-foreground']
  const tone =
    v?.phase === 'failed'
      ? 'bg-destructive/12 text-destructive hover:bg-destructive/18'
      : 'bg-worktree-sidebar-accent/70 text-worktree-sidebar-foreground hover:bg-worktree-sidebar-accent'
  const appMeta =
    v?.appVer && !['dl', 'prep', 'fail'].includes(v.appKind) ? `v${v.appVer}` : notice?.status
  const appBtn =
    v?.appKind === 'avail'
      ? t('agentCliUpdate.update', 'Update')
      : t('sidebarPill.details', 'Details')

  return (
    // The popover stays outside the exit content, so it closes at once when the pill goes.
    <Popover open={open} onOpenChange={setOpen}>
      <CollapsePresence value={entered ? v : null} className="shrink-0">
        {(shown) => (
          <>
            <span role="status" className="sr-only">
              {shown.phase === 'offer'
                ? ''
                : shown.phase === 'updating'
                  ? t('agentCliUpdate.updating', 'Updating…')
                  : shown.label}
            </span>
            <div data-sidebar-update-pill="" data-phase={shown.phase} className={cn(PILL, tone)}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  title={shown.title}
                  aria-label={shown.title ?? shown.label}
                  className={TRIG}
                >
                  <Icon className={cn('size-3.5 shrink-0', ic)} />
                  <span className="truncate font-medium">{shown.label}</span>
                </button>
              </PopoverTrigger>
              {shown.action && (
                <Button
                  type="button"
                  size="xs"
                  variant={shown.phase === 'failed' ? 'destructive-chip' : 'outline'}
                  onClick={onPrimary}
                >
                  {shown.action.label}
                </Button>
              )}
            </div>
          </>
        )}
      </CollapsePresence>
      {v ? (
        <PopoverContent
          tone="panel"
          side="top"
          align="start"
          sideOffset={6}
          wheelScroll
          aria-label={t('statusBar.attention.updates', 'Updates')}
          aria-describedby={localCliBusy ? cliBusyId : undefined}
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
                onClick={() => (v.appKind === 'avail' ? runApp() : openCard())}
              >
                {appBtn}
              </Button>
            </span>
          </div>
          {localCliBusy && (
            <p
              id={cliBusyId}
              className="mx-2 mb-2 rounded-md bg-status-warning-background px-2.5 py-1.5 text-xs text-status-warning-text"
            >
              {t('updates.ready.cliBusy', 'Waiting for local agent CLI update to finish')}
            </p>
          )}
          {v.canDismiss && (
            <div className="flex shrink-0 items-center justify-end bg-muted/30 px-2 py-1.5">
              <Button type="button" variant="ghost-muted" size="xs" onClick={onDismiss}>
                {t('updates.installOnQuit.later', 'Later')}
              </Button>
            </div>
          )}
        </PopoverContent>
      ) : null}
    </Popover>
  )
}
