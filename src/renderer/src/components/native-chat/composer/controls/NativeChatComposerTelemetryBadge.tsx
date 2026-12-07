import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { formatContextTokenCount } from '../../../../../../shared/native-chat/native-chat-context-usage-summary'
import type { NativeChatSessionRunState } from '../../../../../../shared/native-chat/native-chat-session-telemetry'
import { formatSessionTpsLabel } from '../../../../../../shared/native-chat/native-chat-session-tps'
import { useNativeChatSessionTelemetry } from '../../usage/native-chat-session-telemetry-context'

function runStateDotClass(state: NativeChatSessionRunState): string {
  switch (state) {
    case 'working':
      return 'bg-chat-diff-added motion-safe:animate-pulse'
    case 'awaiting_input':
      return 'bg-chat-warning'
    case 'stopping':
      return 'bg-chat-warning motion-safe:animate-pulse'
    case 'failed':
      return 'bg-chat-diff-removed'
    case 'idle':
      return 'bg-chat-foreground-faint'
  }
}

export function NativeChatComposerTelemetryBadge({
  textClassName
}: {
  textClassName: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const telemetry = useNativeChatSessionTelemetry()
  if (!telemetry) {
    return null
  }

  const { runState, tps, cumulativeUsage, currentContext } = telemetry
  const stateLabel =
    runState === 'working'
      ? t('components.native-chat.composerTelemetry.stateGenerating', 'Generating')
      : runState === 'awaiting_input'
        ? t('components.native-chat.composerTelemetry.stateWaiting', 'Waiting')
        : runState === 'stopping'
          ? t('components.native-chat.composerTelemetry.stateStopping', 'Stopping')
          : runState === 'failed'
            ? t('components.native-chat.composerTelemetry.stateFailed', 'Failed')
            : t('components.native-chat.composerTelemetry.stateIdle', 'Idle')

  const stateDetail =
    runState === 'awaiting_input'
      ? t('components.native-chat.composerTelemetry.stateWaitingDetail', 'Waiting for input')
      : stateLabel

  const tpsLabel = tps ? formatSessionTpsLabel(tps) : null
  const totalLabel = cumulativeUsage
    ? t('components.native-chat.composerTelemetry.totalCompact', '{{tokens}} total', {
        tokens: formatContextTokenCount(cumulativeUsage.totalTokens)
      })
    : null

  const inlineParts = [stateLabel, tpsLabel, totalLabel].filter(Boolean)
  const inlineText = inlineParts.join(' · ')

  const tpsDurationSec = tps ? (tps.durationMs / 1000).toFixed(1) : null
  const tpsSourceWord = tps
    ? tps.source === 'exact'
      ? t(
          'components.native-chat.composerTelemetry.sourceExact',
          'Measured from model output tokens'
        )
      : t(
          'components.native-chat.composerTelemetry.sourceEstimated',
          'Estimated from streamed text (provider did not emit output token count)'
        )
    : null
  const tpsStateWord = tps?.live
    ? t('components.native-chat.composerTelemetry.tpsLive', 'Live turn')
    : t('components.native-chat.composerTelemetry.tpsLastTurn', 'Last turn')

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          data-composer-session-telemetry=""
          data-tps-source={tps?.source ?? 'none'}
          data-tps-live={tps?.live ? 'true' : 'false'}
          data-session-run-state={runState}
          aria-label={inlineText}
          className="inline-flex h-5.5 min-w-0 shrink items-center gap-1 rounded px-1.5 font-mono tabular-nums text-chat-foreground-faint select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span
            className={cn('size-1.5 shrink-0 rounded-full', runStateDotClass(runState))}
            aria-hidden
          />
          <span className={textClassName}>{inlineText}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent variant="tab-preview" side="top" sideOffset={4} className="w-76">
        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted-foreground">
              {t('components.native-chat.composerTelemetry.statusHeading', 'Session status')}
            </span>
            <span className="font-medium">{stateDetail}</span>
          </div>

          {tps && tpsLabel && tpsDurationSec && (
            <div className="flex flex-col gap-0.5 border-t border-border/60 pt-1">
              <div className="flex items-center justify-between gap-3">
                <span className="text-muted-foreground">{tpsStateWord}</span>
                <span className="font-mono font-medium">{tpsLabel}</span>
              </div>
              <span className="text-muted-foreground">
                {t(
                  'components.native-chat.composerTelemetry.tpsDetail',
                  '{{tokens}} tok / {{seconds}}s',
                  {
                    tokens: formatContextTokenCount(tps.outputTokens),
                    seconds: tpsDurationSec
                  }
                )}
              </span>
              <span className="text-muted-foreground">{tpsSourceWord}</span>
            </div>
          )}

          <div className="flex flex-col gap-0.5 border-t border-border/60 pt-1">
            {cumulativeUsage ? (
              <>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-muted-foreground">
                    {t(
                      'components.native-chat.composerTelemetry.cumulativeHeading',
                      'Session total ({{turns}} turns)',
                      { turns: cumulativeUsage.turnsCounted }
                    )}
                  </span>
                  <span className="font-mono font-medium">
                    {formatContextTokenCount(cumulativeUsage.totalTokens)}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-muted-foreground">
                  {cumulativeUsage.inputTokens > 0 && (
                    <span>
                      {t(
                        'components.native-chat.composerTelemetry.inputTokens',
                        'Input: {{tokens}}',
                        {
                          tokens: formatContextTokenCount(cumulativeUsage.inputTokens)
                        }
                      )}
                    </span>
                  )}
                  {cumulativeUsage.outputTokens > 0 && (
                    <span>
                      {t(
                        'components.native-chat.composerTelemetry.outputTokens',
                        'Output: {{tokens}}',
                        {
                          tokens: formatContextTokenCount(cumulativeUsage.outputTokens)
                        }
                      )}
                    </span>
                  )}
                  {cumulativeUsage.cacheReadInputTokens > 0 && (
                    <span>
                      {t(
                        'components.native-chat.composerTelemetry.cacheReadTokens',
                        'Cache read: {{tokens}}',
                        { tokens: formatContextTokenCount(cumulativeUsage.cacheReadInputTokens) }
                      )}
                    </span>
                  )}
                  {cumulativeUsage.cacheCreationInputTokens > 0 && (
                    <span>
                      {t(
                        'components.native-chat.composerTelemetry.cacheWriteTokens',
                        'Cache write: {{tokens}}',
                        {
                          tokens: formatContextTokenCount(cumulativeUsage.cacheCreationInputTokens)
                        }
                      )}
                    </span>
                  )}
                </div>
                <span className="text-muted-foreground">
                  {t(
                    'components.native-chat.composerTelemetry.cumulativeNote',
                    'Sum of latest reported response tokens across observed turns in this session (distinct from single-turn context window; excludes unloaded history and intermediate tool-loop calls).'
                  )}
                </span>
              </>
            ) : (
              <div className="flex items-center justify-between gap-3">
                <span className="text-muted-foreground">
                  {t('components.native-chat.composerTelemetry.cumulativeLabel', 'Session total')}
                </span>
                <span className="text-muted-foreground">
                  {t(
                    'components.native-chat.composerTelemetry.notReported',
                    'Not reported by provider'
                  )}
                </span>
              </div>
            )}

            {currentContext && (
              <div className="flex items-center justify-between gap-3 pt-0.5">
                <span className="text-muted-foreground">
                  {t('components.native-chat.composerTelemetry.currentContext', 'Current context')}
                </span>
                <span className="font-mono">
                  {currentContext.windowTokens
                    ? `${formatContextTokenCount(currentContext.usedTokens)} / ${formatContextTokenCount(currentContext.windowTokens)}`
                    : formatContextTokenCount(currentContext.usedTokens)}
                </span>
              </div>
            )}
          </div>
        </div>
      </TooltipContent>
    </Tooltip>
  )
}
