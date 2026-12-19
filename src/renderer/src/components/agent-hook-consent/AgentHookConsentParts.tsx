import { Fragment, useState } from 'react'
import { Check, ChevronDown, CircleHelp } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import type { Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { formatAgentTypeLabel } from '../../../../shared/agent-status/presentation/agent-type-label'
import type { AgentHookConsentTarget } from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookConsentInstallRow } from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent-contract'

export const formatAgentProductName = (agent: AgentHookConsentTarget): string =>
  agent === 'claude' ? 'Claude Code' : formatAgentTypeLabel(agent)

// Why: if this agent's install just failed on the same file with no Orca hooks present, Orca wrote
// nothing there, so a cleanup error on that file is not a leftover; any other error can't prove absence.
export const isCleanRefusal = (
  row: AgentHookConsentInstallRow,
  failed: readonly AgentHookConsentInstallRow[]
): boolean =>
  row.configPath !== '' &&
  failed.some(
    (f) =>
      f.agent === row.agent &&
      f.state === 'error' &&
      !f.managedHooksPresent &&
      f.configPath === row.configPath
  )

/** A path that wraps only after a separator. */
export function ConfigPath({ path }: { path: string }): React.JSX.Element {
  return (
    <code className="rounded bg-muted px-1.5 font-mono text-xs text-foreground [box-decoration-break:clone]">
      {Array.from(path.matchAll(/[^/\\]*[/\\]|[^/\\]+/g), (match) => (
        <Fragment key={`${match.index}-${match[0]}`}>
          {match.index > 0 && <wbr />}
          <span className="whitespace-nowrap">{match[0]}</span>
        </Fragment>
      ))}
    </code>
  )
}

export function AgentHookHelpPopover({
  configPath,
  onOpen,
  t
}: {
  configPath: string
  onOpen: () => void
  t: Translate
}): React.JSX.Element {
  const lines = [
    t('agentHookConsent.help.chat', 'Orca’s chat UI works without these hooks.'),
    t('agentHookConsent.help.approvals', 'Approval prompts stay the same.')
  ]
  return (
    <Popover onOpenChange={(open) => open && onOpen()}>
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
              <p>{t('agentHookConsent.help.writes', 'Adds Orca’s hooks to')}</p>
              <span className="mt-1 block font-mono text-[11px] leading-4 text-foreground/85">
                {configPath.split(/([/\\])/).map((part, index) => (
                  <Fragment key={`${index}-${part}`}>
                    {part}
                    {part === '/' || part === '\\' ? <wbr /> : null}
                  </Fragment>
                ))}
              </span>
            </div>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  )
}

export function AgentHookAllAgentsToggle({
  agents,
  checked,
  disabled,
  onCheckedChange,
  t
}: {
  agents: readonly AgentHookConsentTarget[]
  checked: boolean
  disabled: boolean
  onCheckedChange: (checked: boolean) => void
  t: Translate
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const label = t('agentHookConsent.allAgents', 'Install for all my agents')
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="flex min-w-0 flex-col">
      <div className="flex items-center gap-1.5">
        <Checkbox
          checked={checked}
          disabled={disabled}
          aria-label={label}
          onCheckedChange={(value) => onCheckedChange(value === true)}
        />
        <CollapsibleTrigger asChild>
          <Button type="button" variant="ghost" size="inlineChip">
            <span className="text-[13px] leading-[18px] font-normal">{label}</span>
            <ChevronDown
              className={cn(
                'size-3.5 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none',
                open && 'rotate-180'
              )}
              aria-hidden
            />
          </Button>
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent animation="height">
        <div className="pt-1.5">
          <div role="list" className="rounded-lg border border-input bg-muted/25 px-2 py-1.5">
            {agents.map((agent) => (
              <div
                key={agent}
                role="listitem"
                className="flex items-center gap-2 rounded-sm px-1.5 py-1 text-xs text-muted-foreground"
              >
                <span
                  className="inline-flex size-4 shrink-0 items-center justify-center"
                  aria-hidden
                >
                  <AgentTypeIcon agentType={agent} size={14} />
                </span>
                <span>{formatAgentProductName(agent)}</span>
              </div>
            ))}
          </div>
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}
