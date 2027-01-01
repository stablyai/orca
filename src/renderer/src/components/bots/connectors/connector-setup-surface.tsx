// A connector setup that steps aside for its page in Orca's browser: the dialog stays mounted but out of
// the way, and a pill at the bottom of the window stands in until Expand, ✕, or the setup comes back.
import React, { createContext, useCallback, useContext, useEffect, useId, useState } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { NoticeCloseButton } from '@/components/ui/notice-close-button'
import { cn } from '@/lib/class-names'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { BotAppBrandLogo } from '../apps/BotAppBrandLogo'
import { BotAppLogoBadge } from '../apps/BotAppStepParts'

export function ConnectorSetupPill({
  connector,
  text,
  badge,
  resumeLabel,
  stopLabel,
  onExpand,
  onStop,
  aboveWorkspace = false
}: {
  connector: React.ComponentProps<typeof BotAppBrandLogo>['app']
  text: React.ReactNode
  badge: 'done' | 'waiting' | null
  resumeLabel?: string
  /** Names the setup ✕ ends, e.g. "Stop adding Scout to Linear". */
  stopLabel: string
  onExpand: () => void
  onStop: () => void
  aboveWorkspace?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const textId = useId()
  const highlightResume = resumeLabel !== undefined
  return createPortal(
    <div
      role="status"
      aria-labelledby={textId}
      data-connector-setup-surface=""
      className={cn(
        'fixed bottom-9 left-1/2 flex -translate-x-1/2 items-center rounded-xl border text-[13px] text-popover-foreground',
        highlightResume
          ? 'min-h-[44px] w-max max-w-[calc(100vw-32px)] gap-2.5 border-(--notice-border) bg-(--notice-surface) py-2 pr-4 pl-2.5 shadow-notice'
          : 'h-9 w-[min(372px,calc(100vw-24px))] gap-1.5 border-floating-border bg-popover pr-1 pl-0.5 shadow-floating',
        aboveWorkspace ? 'z-[47]' : 'z-40'
      )}
    >
      <span aria-hidden className="relative shrink-0">
        <BotAppBrandLogo app={connector} />
        {badge ? <BotAppLogoBadge kind={badge} size="sm" /> : null}
      </span>
      <div
        className={
          highlightResume
            ? 'flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-2'
            : 'contents'
        }
      >
        <p
          id={textId}
          className={cn(
            'min-w-0 font-medium',
            highlightResume
              ? 'line-clamp-3 max-w-full flex-auto leading-snug wrap-anywhere'
              : cn('ml-0.5 flex-1', aboveWorkspace ? 'truncate' : 'flex whitespace-pre')
          )}
          title={(aboveWorkspace || highlightResume) && typeof text === 'string' ? text : undefined}
        >
          {text}
        </p>
        <Button size="sm" variant={highlightResume ? 'notice-primary' : 'ghost'} onClick={onExpand}>
          {resumeLabel ?? t('bots.github.pill.expand', 'Expand')}
        </Button>
      </div>
      {highlightResume ? (
        <NoticeCloseButton label={stopLabel} onClick={onStop} />
      ) : (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button size="icon-sm" variant="ghost" aria-label={stopLabel} onClick={onStop}>
              <X />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top">{t('bots.github.pill.stopTip', 'Stop')}</TooltipContent>
        </Tooltip>
      )}
    </div>,
    document.body
  )
}

/**
 * A setup dialog that steps aside to the pill while its page is open in Orca's browser, staying mounted
 * (hidden, non-modal) so its progress lives on; the setup calls `comeBack` once its page is done.
 */
export function useSetupStepAside(): {
  away: boolean
  stepAside: () => void
  comeBack: () => void
} {
  const [away, setAway] = useState(false)
  const stepAside = useCallback(() => setAway(true), [])
  const comeBack = useCallback(() => setAway(false), [])
  return { away, stepAside, comeBack }
}

const UnsavedSetupInputContext = createContext<(unsaved: boolean) => void>(() => {})

/** A step says whether it holds typed text, which a click outside the dialog must not drop. */
export function useUnsavedSetupInput(unsaved: boolean): void {
  const report = useContext(UnsavedSetupInputContext)
  useEffect(() => {
    report(unsaved)
    return () => report(false)
  }, [report, unsaved])
}

/**
 * A connector's setup dialog that can step aside (useSetupStepAside): away, it stays mounted but hidden
 * and non-modal, so the page in Orca's browser is free, and the pill stands in for it. Only Close or
 * the pill's ✕ end it then.
 */
export function ConnectorSetupDialog({
  open,
  onOpenChange,
  aside,
  connector,
  service,
  botName,
  waiting,
  pillResumeLabel,
  pillAboveWorkspace = false,
  contentClassName,
  onOpenAutoFocus,
  children
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  aside: ReturnType<typeof useSetupStepAside>
  connector: React.ComponentProps<typeof BotAppBrandLogo>['app']
  /** The service's name, e.g. "Linear". */
  service: string
  botName: string
  /** The page is still being waited on. */
  waiting: boolean
  pillResumeLabel?: string
  pillAboveWorkspace?: boolean
  contentClassName?: string
  onOpenAutoFocus?: React.ComponentProps<typeof DialogContent>['onOpenAutoFocus']
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const [unsaved, setUnsaved] = useState(false)
  return (
    <Dialog
      open={open}
      modal={!aside.away}
      onOpenChange={(next) => (aside.away && !next ? undefined : onOpenChange(next))}
    >
      {open && aside.away ? (
        <ConnectorSetupPill
          connector={connector}
          text={t('bots.connectorSetup.pill.adding', 'Adding {{name}} to {{service}}', {
            name: botName,
            service
          })}
          badge={waiting ? 'waiting' : null}
          resumeLabel={pillResumeLabel}
          stopLabel={t('bots.connectorSetup.pill.stop', 'Stop adding {{name}} to {{service}}', {
            name: botName,
            service
          })}
          onExpand={aside.comeBack}
          onStop={() => onOpenChange(false)}
          aboveWorkspace={pillAboveWorkspace}
        />
      ) : null}
      {/* It ends on who signed in and who gets access: a trust decision. */}
      <DialogContent
        surface="security"
        scrollable
        className={cn('sm:max-w-lg', contentClassName, aside.away && 'hidden')}
        onOpenAutoFocus={onOpenAutoFocus}
        onInteractOutside={preventOutsideDismissWhenDirty(() => unsaved)}
      >
        <UnsavedSetupInputContext.Provider value={setUnsaved}>
          {open ? children : null}
        </UnsavedSetupInputContext.Provider>
      </DialogContent>
    </Dialog>
  )
}
