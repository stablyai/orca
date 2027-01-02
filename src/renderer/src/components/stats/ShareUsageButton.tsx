import { useCallback, useRef, useState } from 'react'
import { Check, Copy, Share2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '../ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '../ui/dialog'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../ui/tooltip'
import { ShareUsageCard, type ShareUsageCardProps } from './ShareUsageCard'
import { getTotalTokens } from './usage-token-total'
import { appendPartialCostIndicator, formatTokens } from './usage-formatters'
import { useTranslate } from '@/i18n/use-translate'

type ShareUsageButtonProps = ShareUsageCardProps

async function captureCardImageToClipboard(
  getCardNode: () => HTMLDivElement | null
): Promise<'copied' | 'unmounted' | 'failed'> {
  try {
    const { toPng } = await import('html-to-image')
    const cardNode = getCardNode()
    if (!cardNode) {
      return 'unmounted'
    }
    const dataUrl = await toPng(cardNode, {
      pixelRatio: 2,
      backgroundColor: undefined
    })
    await window.api.ui.writeClipboardImage(dataUrl)
    return 'copied'
  } catch {
    return 'failed'
  }
}

function XIcon(): React.JSX.Element {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="currentColor">
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
    </svg>
  )
}

export function ShareUsageButton(props: ShareUsageButtonProps): React.JSX.Element {
  const t = useTranslate()
  const cardRef = useRef<HTMLDivElement>(null)
  const [copied, setCopied] = useState(false)
  const [capturing, setCapturing] = useState(false)
  const copiedResetTimerRef = useRef<number | null>(null)
  // Capture/clipboard IPC may finish after unmount; guard later state writes and reset timers.
  const isMountedRef = useRef(false)

  const clearCopiedResetTimer = useCallback((): void => {
    if (copiedResetTimerRef.current !== null) {
      window.clearTimeout(copiedResetTimerRef.current)
      copiedResetTimerRef.current = null
    }
  }, [])

  const setShareButtonRef = useCallback(
    (node: HTMLButtonElement | null) => {
      isMountedRef.current = node !== null
      if (node === null) {
        clearCopiedResetTimer()
      }
    },
    [clearCopiedResetTimer]
  )

  const captureToClipboard = useCallback(async (): Promise<boolean> => {
    if (!cardRef.current || capturing) {
      return false
    }
    setCapturing(true)
    const outcome = await captureCardImageToClipboard(() => cardRef.current)
    if (isMountedRef.current) {
      setCapturing(false)
      if (outcome === 'failed') {
        toast.error(t('components.native-chat.composerWorkspace.copyFailed', 'Failed to copy'))
      }
    }
    return outcome === 'copied'
  }, [capturing, t])

  const handleCopy = useCallback(async () => {
    const ok = await captureToClipboard()
    if (ok && isMountedRef.current) {
      clearCopiedResetTimer()
      setCopied(true)
      copiedResetTimerRef.current = window.setTimeout(() => {
        copiedResetTimerRef.current = null
        setCopied(false)
      }, 2000)
    }
  }, [captureToClipboard, clearCopiedResetTimer])

  const handleShareToX = useCallback(async () => {
    const { provider, summary, range } = props
    const providerName = provider === 'claude' ? 'Claude' : 'Codex'
    const rangeLabel =
      range === '7d'
        ? 'last 7 days'
        : range === '30d'
          ? 'last 30 days'
          : range === '90d'
            ? 'last 90 days'
            : 'all-time'

    const totalTokens = getTotalTokens(summary)

    const cost = summary.estimatedCostUsd
    const costStr = appendPartialCostIndicator(
      summary,
      cost === null ? 'n/a' : cost < 0.01 ? `$${cost.toFixed(4)}` : `$${cost.toFixed(2)}`
    )

    const lines = [
      `My ${rangeLabel} ${providerName} usage via @orca_build`,
      '',
      `${formatTokens(totalTokens, 'en-US')} tokens · ${costStr} est. cost`,
      '',
      'github.com/stablyai/orca'
    ]
    const url = `https://x.com/intent/post?text=${encodeURIComponent(lines.join('\n'))}`
    await window.api.shell.openUrl(url)
  }, [props])

  return (
    <Dialog>
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <DialogTrigger asChild>
              <Button
                ref={setShareButtonRef}
                variant="ghost"
                size="icon-xs"
                aria-label={t('auto.components.stats.ShareUsageButton.bce08eccb9', 'Share usage')}
              >
                <Share2 className="size-3.5" />
              </Button>
            </DialogTrigger>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {t('auto.components.stats.ShareUsageButton.cecefa7c32', 'Share')}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <DialogContent className="max-w-fit" showCloseButton>
        <DialogHeader>
          <DialogTitle>
            {t('auto.components.stats.ShareUsageButton.bce08eccb9', 'Share usage')}
          </DialogTitle>
        </DialogHeader>
        <div className="flex flex-col items-center gap-3 py-2">
          <ShareUsageCard ref={cardRef} {...props} />
          <div className="flex w-full max-w-[480px] gap-2">
            <Button onClick={() => void handleCopy()} disabled={capturing} className="flex-1">
              {copied ? (
                <>
                  <Check className="mr-2 size-4" />
                  {t('auto.components.stats.ShareUsageButton.bd82c76a70', 'Copied')}
                </>
              ) : (
                <>
                  <Copy className="mr-2 size-4" />
                  {t('auto.components.stats.ShareUsageButton.b295c1c75d', 'Copy image')}
                </>
              )}
            </Button>
            <Button
              variant="outline"
              onClick={() => void handleShareToX()}
              disabled={capturing}
              className="flex-1"
            >
              <span className="mr-2">
                <XIcon />
              </span>
              {t('auto.components.stats.ShareUsageButton.7d6b25323d', 'Share on X')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
