import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { manageConnectors } from '@/components/bots/connectors/bot-connector-descriptions'
import { useTranslate } from '@/i18n/use-translate'
import { useBots, useBotsEnabled, useBotTeamsEvents, useBotWebhooks } from '@/lib/bot-catalog'
import type { Automation } from '../../../../../shared/automations/automation-definition'
import type { Bot } from '../../../../../shared/bot-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { automationWontFire } from './automation-wont-fire'
import { AttentionDot } from '@/components/bots/needs-you/AttentionDot'
import { useOrcaCloudSignedOut } from '../../bots/connectors/orca-cloud-signed-out'

type WontFireProps = { automation: Pick<Automation, 'bot' | 'on' | 'dtstart'> }

/** The host of the automation's bot, whose Orca Cloud says whether webhooks and Teams events run. */
function automationBotHost(
  automation: WontFireProps['automation'],
  bots: readonly Bot[]
): ExecutionHostId | null {
  return bots.find((bot) => bot.id === automation.bot?.botId)?.hostId ?? null
}

/** A list row's dot beside the name, its reason in a tooltip. */
export function AutomationWontFireMark({
  automation,
  bots
}: WontFireProps & { bots: readonly Bot[] }): React.JSX.Element | null {
  const hostId = automationBotHost(automation, bots)
  const webhooks = useBotWebhooks(hostId)
  const wontFire = automationWontFire(
    automation,
    useBotsEnabled() ? bots : [],
    webhooks,
    useOrcaCloudSignedOut(),
    useBotTeamsEvents(hostId)
  )
  if (!wontFire) {
    return null
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="img"
          aria-label={wontFire.label}
          className="ml-1 flex size-4 shrink-0 items-center justify-center"
        >
          <AttentionDot />
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {wontFire.label}
      </TooltipContent>
    </Tooltip>
  )
}

/** The detail's quiet line under the title, with the way to add the connector. */
export function AutomationWontFireNote({
  automation,
  className
}: WontFireProps & { className?: string }): React.JSX.Element {
  const t = useTranslate()
  const bots = useBots(useBotsEnabled())
  const hostId = automationBotHost(automation, bots)
  const wontFire = automationWontFire(
    automation,
    bots,
    useBotWebhooks(hostId),
    useOrcaCloudSignedOut(),
    useBotTeamsEvents(hostId)
  )
  return (
    <Collapse open={Boolean(wontFire)}>
      {wontFire ? (
        <div className={className}>
          <p className={cn('mt-1 flex items-center gap-1.5 text-xs text-muted-foreground')}>
            <AttentionDot />
            <span className="min-w-0 truncate">{wontFire.label}</span>
            {wontFire.needsConnector ? (
              <Button variant="link" size="xs" onClick={() => manageConnectors(wontFire.bot)}>
                {t('automations.openConnectors', 'Open connectors')}
              </Button>
            ) : null}
          </p>
        </div>
      ) : null}
    </Collapse>
  )
}
