import { RefreshCw } from 'lucide-react'
import type { PredictionReport } from '#shared/native-chat/prompt-suggestions/prompt-suggestion-predictor-config'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { TUI_AGENT_DISPLAY_NAMES } from '#shared/agent-launch/catalog/tui-agent-display-names'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import { SettingsRow } from '../form-controls/SettingsFormControls'

function usd(value: number) {
  return `~$${value.toFixed(7).replace(/0{1,5}$/, '')}`
}

export function PredictionActivity({
  report,
  refreshing,
  failed,
  onRefresh
}: {
  report?: PredictionReport
  refreshing?: boolean
  failed?: boolean
  onRefresh: () => void
}) {
  const t = useTranslate()
  const refreshLabel = t('components.settings.prediction.refresh', 'Refresh prediction activity')
  const row = {
    label: t('components.settings.prediction.last', 'Last prediction'),
    labelAccessory: (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={refreshLabel}
            disabled={refreshing}
            onClick={onRefresh}
          >
            <RefreshCw className={refreshing ? 'animate-spin' : undefined} />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {refreshLabel}
        </TooltipContent>
      </Tooltip>
    ),
    note: failed ? (
      <p role="status" className="text-xs text-status-warning-text">
        {t(
          'components.settings.prediction.refreshFailed',
          'Could not refresh prediction activity.'
        )}
      </p>
    ) : undefined
  }
  if (!report) {
    return (
      <SettingsRow
        {...row}
        control={
          <span className="text-xs text-muted-foreground">
            {t('components.settings.prediction.none', 'No predictions yet')}
          </span>
        }
      />
    )
  }
  const source = {
    native: t('components.settings.prediction.native', 'Native'),
    session: t('components.settings.prediction.session', 'Current session'),
    isolated: t('components.settings.prediction.isolated', 'Isolated task'),
    fallback: t('components.settings.prediction.fallback', 'Fallback')
  }[report.source]
  const status = {
    suggestion: t('components.settings.prediction.suggestion', 'Suggestion received'),
    empty: t('components.settings.prediction.empty', 'No suggestion'),
    cancelled: t('components.settings.prediction.cancelled', 'Canceled'),
    failed: t('components.settings.prediction.failed', 'Request failed'),
    unsupported: t('components.settings.prediction.unsupported', 'No compatible source'),
    'cold-cache': t(
      'components.settings.prediction.coldCache',
      'Skipped because cache reuse was uncertain'
    ),
    'authorization-required': t(
      'components.settings.prediction.needsPermission',
      'Waiting for permission'
    ),
    'model-required': t('components.settings.prediction.needsModel', 'Choose a model'),
    'model-mismatch': t('components.settings.prediction.modelMismatch', 'Unexpected model')
  }[report.status]
  const { totals } = report
  const unknownCost = t('components.settings.prediction.unknownCost', 'Cost unknown')
  return (
    <>
      <SettingsRow
        {...row}
        description={[
          isTuiAgent(report.agent) ? TUI_AGENT_DISPLAY_NAMES[report.agent] : report.agent,
          source,
          status,
          report.requested &&
            t('components.settings.prediction.requested', 'Requested {{model}}', {
              model: report.requested
            }),
          report.effort,
          report.elapsedMs === undefined ? undefined : `${report.elapsedMs} ms`
        ]
          .filter(Boolean)
          .join(' · ')}
        control={
          <div className="max-w-64 break-words text-right text-xs text-muted-foreground">
            {report.actual ?? t('components.settings.prediction.unknownModel', 'Model unreported')}
            <br />
            {t(
              'components.settings.prediction.usage',
              'Input {{input}} · Read {{read}} · Write {{write}} · Output {{output}}',
              {
                input: report.input ?? '—',
                read: report.cacheRead ?? '—',
                write: report.cacheWrite ?? '—',
                output: report.output ?? '—'
              }
            )}
            <br />
            {report.cacheHit !== undefined && (
              <>
                {t('components.settings.prediction.hitRate', '{{percent}}% cache hit', {
                  percent: (report.cacheHit * 100).toFixed(2)
                })}
                {' · '}
              </>
            )}
            {report.costUsd === undefined
              ? unknownCost
              : report.costBasis === 'estimate'
                ? t('components.settings.prediction.estimated', 'Estimated {{cost}}', {
                    cost: usd(report.costUsd)
                  })
                : t('components.settings.prediction.reported', 'Reported {{cost}}', {
                    cost: usd(report.costUsd)
                  })}
          </div>
        }
      />
      {totals && totals.attempts > 0 && (
        <SettingsRow
          label={t('components.settings.prediction.sinceStart', 'Since host startup')}
          description={t(
            'components.settings.prediction.coverage',
            'Of {{attempts}} prediction attempts, {{metered}} have usage data and {{priced}} have reported or estimated costs. Each suggestion counts once across devices.',
            totals
          )}
          control={
            <div className="max-w-64 text-right text-xs text-muted-foreground">
              {t(
                'components.settings.prediction.acceptance',
                '{{accepted}} accepted of {{displayed}} shown',
                totals
              )}
              <br />
              {totals.priced
                ? t('components.settings.prediction.knownCost', 'Known cost {{cost}}', {
                    cost: usd(totals.knownCostUsd)
                  })
                : unknownCost}
              {totals.accepted > 0 && totals.priced > 0 && (
                <div>
                  {t('components.settings.prediction.perAccepted', '{{cost}} per acceptance', {
                    cost: usd(totals.knownCostUsd / totals.accepted)
                  })}
                </div>
              )}
            </div>
          }
        />
      )}
    </>
  )
}
