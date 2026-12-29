import { useRef, useState } from 'react'
import { Info } from 'lucide-react'
import { parseOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { Button } from '@/components/ui/button'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'

export function NativeChatSessionIdButton({
  resolveOrcaSessionId
}: {
  resolveOrcaSessionId: () => Promise<string | null>
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('components.native-chat.orcaSessionId', 'Orca session ID')
  const [address, setAddress] = useState<string | null>()
  const attempt = useRef(0)

  const load = async (): Promise<void> => {
    const current = ++attempt.current
    setAddress(undefined)
    const result = await resolveOrcaSessionId().catch(() => null)
    if (current === attempt.current) {
      setAddress(typeof result === 'string' && parseOrcaSessionAddress(result) ? result : null)
    }
  }

  return (
    <Popover
      onOpenChange={(open) => {
        if (open) {
          void load()
        } else {
          attempt.current++
        }
      }}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="pane-title"
              size="icon-xs"
              aria-label={label}
              onClick={(event) => event.stopPropagation()}
            >
              <Info className="size-3" />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {label}
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        aria-label={label}
        align="end"
        collisionPadding={8}
        className="w-64 max-w-[var(--radix-popover-content-available-width)]"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="p-3 text-xs">
          <div className="mb-1 font-medium">{label}</div>
          <div className="flex min-h-8 items-center justify-between gap-2">
            {address === undefined ? (
              <DelayedLoadingStatus label={t('common.loading', 'Loading…')} />
            ) : address === null ? (
              <>
                <span role="status" className="text-muted-foreground">
                  {t(
                    'components.native-chat.orcaSessionIdUnavailable',
                    'Unable to load the session ID.'
                  )}
                </span>
                <Button type="button" variant="ghost" size="xs" onClick={() => void load()}>
                  {t('common.retry', 'Retry')}
                </Button>
              </>
            ) : (
              <>
                <code dir="ltr" className="min-w-0 font-mono [overflow-wrap:anywhere] select-text">
                  {address}
                </code>
                <CopyTextButton
                  text={address}
                  label={t(
                    'components.native-chat.contextMenu.copyOrcaSessionId',
                    'Copy Orca Session ID'
                  )}
                  writeText={(text) =>
                    copyClipboardText({
                      text,
                      failureMessage: t(
                        'components.native-chat.contextMenu.orcaSessionIdCopyFailed',
                        'Unable to copy Orca session ID'
                      )
                    })
                  }
                />
              </>
            )}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}
