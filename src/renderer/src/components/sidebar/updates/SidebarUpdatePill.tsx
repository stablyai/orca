import React, { useEffect, useState } from 'react'
import { CircleAlert, CircleCheck, Clock3, Download, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { appUpdateNotice } from '@/components/status-bar/attention/attention-update-notices'
import * as cliList from '@/components/status-bar/updates/AgentCliUpdateList'
import { useAgentCliUpdateGroups } from '@/components/agent-cli-update/use-agent-cli-update-groups'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store/index'
import { agentCliUpdateHostTarget } from '@/store/slices/runtime-host-updates/agent-cli-updates'
import * as model from './sidebar-update-pill-model'
import { SpinnerFrame } from '@/components/ui/LoadingSpinner'

export const DONE_HIDE_MS = 3000
export const EXIT_MS = 150

const PILL =
  'mx-2 mb-1.5 flex min-h-8 items-center gap-1.5 rounded-lg px-2 py-1 text-xs transition-colors'
const TRIG =
  'flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-sm text-left outline-none focus-visible:ring-1 focus-visible:ring-ring'

type Props = {
  rev?: number
  session: model.PillSession | null
  onSessionChange: React.Dispatch<React.SetStateAction<model.PillSession | null>>
  onDismissed: () => void
}

export function SidebarUpdatePill({ rev = 0, session, onSessionChange, onDismissed }: Props) {
  const t = useTranslate()
  const updateStatus = useAppStore((x) => x.updateStatus)
  const dismissedUpdateVersion = useAppStore((x) => x.dismissedUpdateVersion)
  const updateUserInitiatedCycle = useAppStore((x) => x.updateUserInitiatedCycle)
  const agentCliUpdates = useAppStore((x) => x.agentCliUpdates)
  const groups = useAgentCliUpdateGroups()
  const [open, setOpen] = useState(false)
  const [focused, setFocused] = useState(false)

  const st = { updateStatus, dismissedUpdateVersion, updateUserInitiatedCycle, agentCliUpdates }
  const v = model.deriveSidebarUpdatePillView(st, groups, session, undefined, { t, rev })
  const exiting = session?.exiting === true
  const paused = open || focused

  useEffect(() => {
    if (session && v?.phase === 'updating' && !v.sessionBusy) {
      onSessionChange(null)
      return
    }
    const ms = exiting ? EXIT_MS : v?.phase === 'done' && !paused ? DONE_HIDE_MS : null
    if (ms === null) {
      return
    }
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    const id = window.setTimeout(
      () => onSessionChange((c) => (exiting || reduced || !c ? null : { ...c, exiting: true })),
      ms
    )
    return () => window.clearTimeout(id)
  }, [exiting, onSessionChange, paused, session, v?.phase, v?.sessionBusy])

  if (!v) {
    return null
  }

  const openCard = () => {
    setOpen(false)
    useAppStore.getState().setUpdateCardCollapsed(false)
  }
  const runApp = (startingLocal = false) => {
    const s = updateStatus
    const err = v.appKind === 'fail' && s.state === 'error' ? s : null
    const card =
      s.state === 'downloaded' &&
      (s.requiredByTeam || s.requiredByOrca || s.installOnQuit || s.teamRestart)
    if (v.appKind === 'avail' || (err?.failurePhase === 'download' && err.retryable !== false)) {
      void window.api.updater.download()
    } else if (
      (v.appKind === 'ready' || err?.retryAction === 'install') &&
      !v.localCliBusy &&
      !startingLocal &&
      !card
    ) {
      setOpen(false)
      void window.api.updater.quitAndInstall()
    } else {
      openCard()
    }
  }
  const startClis = (rows: readonly cliList.AgentCliUpdateRow[]) => {
    if (!rows.length) {
      return
    }
    onSessionChange((c) => {
      const m = new Map(
        (c && !c.exiting ? c.targets : []).map((x) => [`${x.hostKey}\0${x.agent}`, x])
      )
      rows.forEach((r) => m.set(`${r.hostKey}\0${r.agent}`, { hostKey: r.hostKey, agent: r.agent }))
      return { targets: [...m.values()], exiting: false }
    })
    rows.forEach(cliList.runAgentCliUpdateRow)
  }
  const onPrimary = () => {
    const startingLocal = v.actionRows.some((r) => r.hostKey === '')
    startClis(v.actionRows)
    const k = v.action?.kind
    if (k === 'restart' || (k === 'update' && v.appKind === 'avail')) {
      runApp(startingLocal)
    } else if (k === 'retry' && v.appKind === 'fail') {
      const err = updateStatus.state === 'error' ? updateStatus : null
      if (!(err?.retryAction === 'install' && (v.localCliBusy || startingLocal))) {
        runApp(startingLocal)
      }
    }
  }
  const onDismiss = () => {
    setOpen(false)
    model.dismissPillClis(v.cliGroups.flatMap((g) => g.rows))
    if (v.dismissAppVer) {
      const store = useAppStore.getState()
      store.dismissUpdate(v.dismissAppVer)
      if (updateStatus.state === 'downloaded' || updateStatus.state === 'error') {
        store.setUpdateCardCollapsed(true)
      }
    }
    onSessionChange(null)
    onDismissed()
  }

  const notice = v.appKind ? appUpdateNotice(updateStatus, t) : null
  const [Icon, ic] =
    v.phase === 'updating'
      ? [Loader2, 'text-muted-foreground']
      : v.phase === 'failed'
        ? [CircleAlert, '']
        : v.phase === 'done' || v.appKind === 'ready' || v.appKind === 'ready-man'
          ? [CircleCheck, 'text-status-success']
          : v.appKind === 'wait'
            ? [Clock3, 'text-status-warning-text']
            : [Download, 'text-muted-foreground']
  const tone =
    v.phase === 'failed'
      ? 'bg-destructive/12 text-destructive hover:bg-destructive/18'
      : 'bg-worktree-sidebar-accent/70 text-worktree-sidebar-foreground hover:bg-worktree-sidebar-accent'
  const appMeta =
    v.appVer && !['dl', 'prep', 'fail'].includes(v.appKind ?? '') ? `v${v.appVer}` : notice?.status
  const appBtn =
    v.appKind === 'avail'
      ? t('agentCliUpdate.update', 'Update')
      : v.appKind === 'ready'
        ? t('sidebarPill.restart', 'Restart')
        : t('sidebarPill.details', 'Details')

  return (
    <div
      inert={exiting || undefined}
      className={exiting ? 'animate-update-card-exit motion-reduce:animate-none' : undefined}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={(e) => {
        if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) {
          setFocused(false)
        }
      }}
    >
      <span role="status" className="sr-only">
        {v.phase === 'offer'
          ? ''
          : v.phase === 'updating'
            ? t('agentCliUpdate.updating', 'Updating…')
            : v.label}
      </span>
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          if (next) {
            const check = useAppStore.getState().checkAgentCliUpdatesOnOpen
            groups.forEach((g) => void check(agentCliUpdateHostTarget(g.hostKey)))
          }
        }}
      >
        <div data-sidebar-update-pill="" data-phase={v.phase} className={cn(PILL, tone)}>
          <PopoverTrigger asChild>
            <button type="button" title={v.title} aria-label={v.title ?? v.label} className={TRIG}>
              {v.phase === 'updating' ? (
                <SpinnerFrame>
                  <Icon className={cn('block size-3.5', ic)} />
                </SpinnerFrame>
              ) : (
                <Icon className={cn('size-3.5 shrink-0', ic)} />
              )}
              <span className="truncate font-medium">{v.label}</span>
            </button>
          </PopoverTrigger>
          {v.action && (
            <Button
              type="button"
              size="xs"
              variant={v.phase === 'failed' ? 'destructive-chip' : 'outline'}
              disabled={v.action.disabled}
              onClick={onPrimary}
            >
              {v.action.label}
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
          <div className="max-h-[min(320px,60vh)] overflow-y-auto scrollbar-sleek">
            {v.appKind && (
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
                    disabled={v.appKind === 'ready' && v.localCliBusy}
                    onClick={() =>
                      v.appKind === 'avail' || v.appKind === 'ready' ? runApp() : openCard()
                    }
                  >
                    {appBtn}
                  </Button>
                </span>
              </div>
            )}
            {v.cliGroups.length > 0 && (
              <cliList.AgentCliUpdateList
                groups={v.cliGroups}
                onUpdate={(r) => startClis([r])}
                onUpdateAll={() => startClis(v.updateAllRows)}
              />
            )}
          </div>
          {v.canDismiss && (
            <div className="flex shrink-0 items-center justify-end bg-muted/30 px-2 py-1.5">
              <Button type="button" variant="ghost-muted" size="xs" onClick={onDismiss}>
                {t('updates.installOnQuit.later', 'Later')}
              </Button>
            </div>
          )}
        </PopoverContent>
      </Popover>
    </div>
  )
}
