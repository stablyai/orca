import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { Check, Copy, ExternalLink, Globe, Settings } from 'lucide-react'
import { toast } from 'sonner'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { useTranslate } from '@/i18n/use-translate'
import { BROWSER_TERMINAL_LINK_ACTIONS_SETTINGS_TARGET_ID } from '@/components/settings/navigation/settings-navigation-types'
import { useAppStore } from '@/store/index'
import type { LinkAction, LinkActionRequest } from './link-action-request'

type LinkActionPopoverProps<TRequest extends LinkActionRequest> = {
  request: TRequest | null
  onClose: (dismissed?: TRequest) => void
  onPointerDownOutside?: (event: Event) => void
  onOpenSettings?: (() => void) | null
}

function ActionRow({
  action,
  shortcut,
  onRun
}: {
  action: LinkAction
  shortcut: 'primary' | 'alternate' | null
  onRun: () => void
}): React.JSX.Element {
  const isMac = navigator.userAgent.includes('Mac')
  const keys =
    shortcut === 'alternate'
      ? ['⇧', isMac ? '⌘' : 'Ctrl', 'Click']
      : shortcut === 'primary'
        ? [isMac ? '⌘' : 'Ctrl', 'Click']
        : null

  return (
    <Button
      className="h-8 w-full justify-start gap-1.5 px-1.5 text-[13px] font-normal has-[>svg]:px-1.5"
      variant="ghost"
      onClick={onRun}
    >
      {action.external === true ? <ExternalLink className="size-3.5" /> : null}
      {action.external === false ? <Globe className="size-3.5" /> : null}
      <span className="min-w-0 flex-1 truncate text-left" title={action.label}>
        {action.label}
      </span>
      {keys ? (
        <ShortcutKeyCombo keys={keys} keyCapClassName="min-w-5 px-1 py-0 text-[11px]" />
      ) : null}
    </Button>
  )
}

function SecondaryActionRow({
  action,
  onRun
}: {
  action: LinkAction
  onRun: () => void
}): React.JSX.Element | null {
  const [availability, setAvailability] = useState<{
    action: LinkAction
    available: boolean
  } | null>(null)
  useEffect(() => {
    if (!action.isAvailable) {
      return
    }
    let cancelled = false
    void action.isAvailable().then(
      (available) => {
        if (!cancelled) {
          setAvailability({ action, available })
        }
      },
      () => {
        if (!cancelled) {
          setAvailability({ action, available: false })
        }
      }
    )
    return () => {
      cancelled = true
    }
  }, [action])
  if (action.isAvailable && (availability?.action !== action || !availability.available)) {
    return null
  }
  return <ActionRow action={action} shortcut={null} onRun={onRun} />
}

export function LinkActionPopover<TRequest extends LinkActionRequest>({
  request,
  onClose,
  onPointerDownOutside,
  onOpenSettings
}: LinkActionPopoverProps<TRequest>): React.JSX.Element {
  const t = useTranslate()
  const openSettingsPage = useAppStore((state) => state.openSettingsPage)
  const openSettingsTarget = useAppStore((state) => state.openSettingsTarget)
  const isFilePath = request?.kind === 'file'
  const canCopyDestination = isFilePath || request?.kind === 'url'
  const copyableDestination = canCopyDestination
    ? (request?.copyValue ?? request?.destination ?? '')
    : ''
  const { copyText, status: copyStatus } = useClipboardTextCopyFeedback(copyableDestination)
  const copyInFlightRef = useRef(false)
  const contentRef = useRef<HTMLDivElement>(null)
  const dismissOnOutsidePointerDown = useEffectEvent((event: PointerEvent): void => {
    if (!request || (event.target instanceof Node && contentRef.current?.contains(event.target))) {
      return
    }
    onPointerDownOutside?.(event)
    onClose(request)
  })
  useEffect(() => {
    if (!request) {
      return
    }
    // Why: Radix defers outside dismissal to the click and skips it when the click's
    // propagation is stopped, which hover cards and sidebar cards both do.
    document.addEventListener('pointerdown', dismissOnOutsidePointerDown, true)
    return () => document.removeEventListener('pointerdown', dismissOnOutsidePointerDown, true)
  }, [request])
  const virtualRef = useMemo(
    () => ({
      current: {
        getBoundingClientRect: () => new DOMRect(request?.anchorX ?? 0, request?.anchorY ?? 0, 0, 0)
      }
    }),
    [request?.anchorX, request?.anchorY]
  )

  const runAction = (action: LinkAction): void => {
    onClose()
    request?.restoreFocus()
    void action.run()
  }

  const settingsLabel = t(
    'auto.components.terminal.pane.TerminalLinkActionPopover.terminalLinkSettings',
    'Terminal link settings'
  )
  const copyLabel =
    copyStatus === 'copied'
      ? t('auto.components.terminal.pane.TerminalLinkActionPopover.copied', 'Copied')
      : isFilePath
        ? t(
            'auto.components.terminal.pane.TerminalLinkActionPopover.copyFilePath',
            'Copy file path'
          )
        : t('auto.components.terminal.pane.TerminalLinkActionPopover.copyLink', 'Copy link')

  const copiedMessage = isFilePath
    ? t(
        'auto.components.terminal.pane.TerminalLinkActionPopover.copiedFilePath',
        'Copied file path'
      )
    : t('auto.components.terminal.pane.TerminalLinkActionPopover.copiedLink', 'Copied link')
  const copyFailedMessage = isFilePath
    ? t(
        'auto.components.terminal.pane.TerminalLinkActionPopover.copyFilePathFailed',
        'Failed to copy file path'
      )
    : t(
        'auto.components.terminal.pane.TerminalLinkActionPopover.copyLinkFailed',
        'Failed to copy link'
      )

  const copyDestination = async (): Promise<void> => {
    if (copyInFlightRef.current) {
      return
    }
    copyInFlightRef.current = true
    try {
      if (await copyText()) {
        toast.success(copiedMessage)
        return
      }
      toast.error(copyFailedMessage)
    } finally {
      copyInFlightRef.current = false
    }
  }

  const openTerminalLinkSettings = (): void => {
    onClose()
    onOpenSettings?.()
    openSettingsTarget({
      pane: 'browser',
      repoId: null,
      sectionId: BROWSER_TERMINAL_LINK_ACTIONS_SETTINGS_TARGET_ID
    })
    openSettingsPage()
  }

  return (
    <Popover
      open={request !== null}
      onOpenChange={(open) => !open && onClose(request ?? undefined)}
    >
      <PopoverAnchor virtualRef={virtualRef} />
      {request ? (
        <PopoverContent
          ref={contentRef}
          align="start"
          side="top"
          sideOffset={6}
          collisionPadding={8}
          className="w-max min-w-52 max-w-[min(21rem,calc(100vw-1rem))] p-1"
          data-link-action-popover
          data-terminal-link-action-popover
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onEscapeKeyDown={() => request.restoreFocus()}
        >
          <div className="mb-0.5 flex items-center gap-1 overflow-hidden border-b border-border px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
            <span
              className="line-clamp-2 min-w-0 flex-1 break-all"
              data-terminal-link-destination
              title={request.destination}
            >
              {request.destination}
            </span>
            {canCopyDestination ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    aria-label={copyLabel}
                    className="text-muted-foreground"
                    size="icon-xs"
                    variant="ghost"
                    onClick={() => void copyDestination()}
                  >
                    {copyStatus === 'copied' ? <Check /> : <Copy />}
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={4}>
                  {copyLabel}
                </TooltipContent>
              </Tooltip>
            ) : null}
            {onOpenSettings !== null ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    aria-label={settingsLabel}
                    className="text-muted-foreground"
                    size="icon-xs"
                    variant="ghost"
                    onClick={openTerminalLinkSettings}
                  >
                    <Settings />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={4}>
                  {settingsLabel}
                </TooltipContent>
              </Tooltip>
            ) : null}
          </div>
          <ActionRow
            action={request.primary}
            shortcut="primary"
            onRun={() => runAction(request.primary)}
          />
          {request.alternate ? (
            <ActionRow
              action={request.alternate}
              shortcut="alternate"
              onRun={() => runAction(request.alternate!)}
            />
          ) : null}
          {request.secondaryActions?.map((action) => (
            <SecondaryActionRow
              key={action.label}
              action={action}
              onRun={() => runAction(action)}
            />
          ))}
        </PopoverContent>
      ) : null}
    </Popover>
  )
}
