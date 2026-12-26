import { useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import {
  formatColdCacheEstimateRange,
  type ModelSwitchCostEstimate
} from '#shared/native-chat/model-switch-cost'
import { formatContextTokenCount } from '#shared/native-chat/native-chat-context-usage-summary'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'

type ModelSwitchCostWarningDialogProps = {
  open: boolean
  targetModelLabel: string
  estimate: ModelSwitchCostEstimate | null
  canCompact: boolean
  canStartFresh: boolean
  busy: boolean
  onCancel: () => void
  onContinue: (suppressFutureWarnings: boolean) => void
  onCompactFirst?: (suppressFutureWarnings: boolean) => void
  onStartFresh?: (suppressFutureWarnings: boolean) => void
}

function formatRatePerMillion(rate: number): string {
  return `$${Number(rate.toFixed(2))}`
}

import type { useModelSwitchCostGuard } from './use-model-switch-cost-guard'

export function ModelSwitchCostGuardDialog({
  guard,
  canCompact,
  canStartFresh
}: {
  guard: ReturnType<typeof useModelSwitchCostGuard>
  canCompact: boolean
  canStartFresh: boolean
}): React.JSX.Element {
  return (
    <ModelSwitchCostWarningDialog
      open={guard.pending !== null}
      targetModelLabel={guard.pending?.targetModelLabel ?? ''}
      estimate={guard.pending?.estimate ?? null}
      canCompact={canCompact}
      canStartFresh={canStartFresh}
      busy={guard.busy}
      onCancel={guard.handleCancel}
      onContinue={guard.handleContinue}
      onCompactFirst={(suppress) => void guard.handleCompactFirst(suppress)}
      onStartFresh={(suppress) => void guard.handleStartFresh(suppress)}
    />
  )
}

export function ModelSwitchCostWarningDialog({
  open,
  targetModelLabel,
  estimate,
  canCompact,
  canStartFresh,
  busy,
  onCancel,
  onContinue,
  onCompactFirst,
  onStartFresh
}: ModelSwitchCostWarningDialogProps): React.JSX.Element {
  const t = useTranslate()
  const [suppressFuture, setSuppressFuture] = useState(false)

  const promptTokensText = estimate ? formatContextTokenCount(estimate.promptTokens) : '0'
  const thresholdText =
    estimate?.longContextThresholdTokens !== null &&
    estimate?.longContextThresholdTokens !== undefined
      ? formatContextTokenCount(estimate.longContextThresholdTokens)
      : null
  const costRangeText =
    estimate?.coldCacheMinUsd !== null &&
    estimate?.coldCacheMinUsd !== undefined &&
    estimate.coldCacheMaxUsd !== null &&
    estimate.coldCacheMaxUsd !== undefined
      ? formatColdCacheEstimateRange(estimate.coldCacheMinUsd, estimate.coldCacheMaxUsd)
      : null
  const rateText =
    estimate?.activeCacheWriteMinPerMillionUsd !== null &&
    estimate?.activeCacheWriteMinPerMillionUsd !== undefined &&
    estimate.activeCacheWriteMaxPerMillionUsd !== null &&
    estimate.activeCacheWriteMaxPerMillionUsd !== undefined
      ? estimate.activeCacheWriteMinPerMillionUsd === estimate.activeCacheWriteMaxPerMillionUsd
        ? formatRatePerMillion(estimate.activeCacheWriteMinPerMillionUsd)
        : `${formatRatePerMillion(estimate.activeCacheWriteMinPerMillionUsd)}–${formatRatePerMillion(estimate.activeCacheWriteMaxPerMillionUsd)}`
      : null

  const handleDismiss = (): void => {
    if (busy) {
      return
    }
    setSuppressFuture(false)
    onCancel()
  }

  const runAction = (callback: (suppress: boolean) => void): void => {
    const nextSuppress = suppressFuture
    setSuppressFuture(false)
    callback(nextSuppress)
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          handleDismiss()
        }
      }}
    >
      <DialogContent className="sm:max-w-md" busy={busy}>
        <DialogHeader>
          <DialogTitle size="compact">
            <span className="flex items-center gap-2">
              <AlertTriangle className="size-4 shrink-0 text-chat-warning" aria-hidden />
              <span>
                {estimate?.exceedsLongContextTier
                  ? t(
                      'components.native-chat.modelSwitchCost.tierTitle',
                      'Prompt exceeds long-context pricing tier'
                    )
                  : t(
                      'components.native-chat.modelSwitchCost.expensiveTitle',
                      'Cold-cache cost before switching models'
                    )}
              </span>
            </span>
          </DialogTitle>
          <DialogDescription size="compact">
            {t(
              'components.native-chat.modelSwitchCost.description',
              'Switching to {{model}} on this {{tokens}}-token prompt will not reuse the previous model’s prompt cache.',
              { model: targetModelLabel, tokens: promptTokensText }
            )}
          </DialogDescription>
        </DialogHeader>

        {estimate ? (
          <div className="space-y-2 rounded-lg border border-border bg-card p-3 text-xs">
            {estimate.exceedsLongContextTier && thresholdText ? (
              <p className="font-medium text-chat-warning">
                {t(
                  'components.native-chat.modelSwitchCost.exceedsTierLine',
                  'Current prompt ({{tokens}}) exceeds {{model}}’s {{threshold}} higher-tier threshold.',
                  {
                    tokens: promptTokensText,
                    model: targetModelLabel,
                    threshold: thresholdText
                  }
                )}
              </p>
            ) : null}

            {costRangeText ? (
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-muted-foreground">
                  {t(
                    'components.native-chat.modelSwitchCost.firstRequestEstimateLabel',
                    'Est. first request input cost (cold cache)'
                  )}
                </span>
                <span className="font-medium tabular-nums text-foreground">{costRangeText}</span>
              </div>
            ) : null}

            <p className="text-2xs text-muted-foreground">
              {rateText
                ? t(
                    'components.native-chat.modelSwitchCost.assumptionsWithRate',
                    'Input-only estimate (excludes output tokens): assumes 0% cache reads on the first request at {{rate}} / 1M input or cache-write tokens for {{tokens}} prompt tokens. API usage estimate before credits, not a card charge.',
                    { rate: rateText, tokens: promptTokensText }
                  )
                : t(
                    'components.native-chat.modelSwitchCost.assumptionsBasic',
                    'Input-only estimate (excludes output tokens): assumes 0% cache reads on the first request after switching models. API usage estimate before credits, not a card charge.'
                  )}
            </p>
          </div>
        ) : null}

        <div className="flex items-start gap-2 pt-1">
          <Checkbox
            id="suppress-model-switch-cost-warning"
            checked={suppressFuture}
            onCheckedChange={(checked) => setSuppressFuture(checked === true)}
            className="mt-0.5"
          />
          <Label htmlFor="suppress-model-switch-cost-warning" variant="dialog">
            {t(
              'components.native-chat.modelSwitchCost.dontWarnAgain',
              'Don’t warn before expensive model switches'
            )}
          </Label>
        </div>

        <DialogFooter className="flex-wrap sm:justify-between">
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={handleDismiss}>
            {t('common.cancel', 'Cancel')}
          </Button>
          <div className="flex flex-wrap items-center gap-2">
            {canCompact && onCompactFirst ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => runAction(onCompactFirst)}
              >
                {t('components.native-chat.modelSwitchCost.compactFirst', 'Compact first')}
              </Button>
            ) : null}
            {canStartFresh && onStartFresh ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => runAction(onStartFresh)}
              >
                {t(
                  'components.native-chat.modelSwitchCost.startFresh',
                  'Clear chat, then choose a model'
                )}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="default"
              size="sm"
              disabled={busy}
              onClick={() => runAction(onContinue)}
            >
              {t('components.native-chat.modelSwitchCost.continueSwitch', 'Switch anyway')}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
