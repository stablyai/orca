import { Fragment } from 'react'
import { Check, CircleHelp } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { Translate } from '@/i18n/use-translate'
import type { AgentHookTarget } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { formatAgentProductName } from '../../../../shared/agent-status/presentation/agent-type-label'

function BreakablePath({ path }: { path: string }): React.JSX.Element {
  const parts = path.split(/([/\\])/)
  return (
    <span className="mt-1 block font-mono text-[11px] leading-4 text-foreground/85 break-normal">
      {parts.map((part, index) => (
        <Fragment key={`${index}-${part}`}>
          {part}
          {part === '/' || part === '\\' ? <wbr /> : null}
        </Fragment>
      ))}
    </span>
  )
}

export function AgentHookHelpPopover({
  agent,
  configPath,
  t
}: {
  agent: AgentHookTarget
  configPath: string
  t: Translate
}): React.JSX.Element {
  const name = formatAgentProductName(agent)
  const lines = [
    t(
      'agentHookConsent.safe.scope',
      'Hooks enable detailed status updates and notifications for agent CLIs running in Orca’s terminals. Orca’s chat UI works without these hooks.'
    ),
    t('agentHookConsent.safe.free', 'Free: no tokens or usage.'),
    t('agentHookConsent.safe.asks', '{{agent}} still asks you before acting, just like today.', {
      agent: name
    }),
    t('agentHookConsent.safe.turnOff', 'Turn off anytime in Settings › Agents.'),
    t(
      'agentHookConsent.safe.remove',
      'Where Remove is available, you can remove hooks anytime in Settings › Agents.'
    )
  ]
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost-muted-disclosure"
          size="icon-xs"
          aria-label={t('agentHookConsent.whatHooksDo', 'What hooks do')}
        >
          <CircleHelp />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        tone="panel"
        side="bottom"
        align="end"
        sideOffset={6}
        collisionPadding={12}
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <div className="w-72 max-w-[calc(100vw-1.5rem)] p-3 text-xs leading-relaxed">
          <ul className="space-y-1.5">
            {lines.map((line) => (
              <li key={line} className="grid grid-cols-[14px_1fr] items-start gap-1.5">
                <Check className="mt-0.5 size-3.5 text-status-success" />
                <span>{line}</span>
              </li>
            ))}
          </ul>
          {configPath ? (
            <div className="mt-2.5 border-t border-border/60 pt-2 text-muted-foreground">
              <p>{t('agentHookConsent.safe.writes', 'Adds Orca’s hooks to')}</p>
              <BreakablePath path={configPath} />
            </div>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  )
}
