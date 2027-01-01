import { Pencil, Trash2 } from 'lucide-react'
import { formatCustomAcpArgsText } from '#shared/acp/custom-acp-agents'
import { customAcpAgentIcon } from '#shared/acp/custom-acp-agent-icon'
import type {
  CustomCliAgentConfig,
  CustomCliHookPreset
} from '#shared/agent-launch/custom-cli-agents'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { SETTINGS_GROUP_ROW_BLEED_CLASS } from '../section-layout/SettingsGroup'
import { useConfirmCustomAgentRemoval } from './use-confirm-custom-agent-removal'
import type { CustomCliAgentsController } from './use-custom-cli-agents'

function hookPresetBadge(preset: CustomCliHookPreset | undefined, t: Translate): string | null {
  switch (preset) {
    case 'osc-7501':
      return t('settings.chat.customCli.badgeOsc', 'OSC 7501')
    case 'http-status':
      return t('settings.chat.customCli.badgeHttpStatus', 'HTTP webhook')
    case 'claude-hooks':
      return t('settings.chat.customCli.badgeClaudeHooks', 'Claude hooks')
    case 'pi-extension':
      return t('settings.chat.customCli.badgePiExtension', 'Pi extension')
    case 'none':
    case undefined:
      return null
  }
}

export function CustomCliAgentsRows({
  id,
  controller,
  embedded = false,
  onEdit
}: {
  id?: string
  controller: CustomCliAgentsController
  embedded?: boolean
  onEdit: (agent: CustomCliAgentConfig) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const confirmRemoval = useConfirmCustomAgentRemoval(controller.hostLabel)
  const { setting, agents } = controller

  if (setting.state !== 'ready' || agents.length === 0) {
    return embedded && id ? <div id={id} className="scroll-mt-8" /> : null
  }

  return (
    <div id={id} className={embedded ? 'border-t border-border' : undefined}>
      {embedded ? (
        <div
          className={`${SETTINGS_GROUP_ROW_BLEED_CLASS} flex items-center justify-between border-b border-border bg-muted/35 py-2 text-2xs font-semibold tracking-wider text-muted-foreground uppercase`}
        >
          <span>{t('settings.chat.customCli.addedSubsection', 'Custom CLI · Terminal')}</span>
          <span className="tabular-nums">{agents.length}</span>
        </div>
      ) : null}
      <div className="divide-y divide-border">
        {agents.map((agent) => {
          const commandLine = [agent.command, formatCustomAcpArgsText(agent.args)]
            .filter(Boolean)
            .join(' ')
          const hookLabel = hookPresetBadge(agent.hookPreset, t)
          return (
            <div
              key={agent.id}
              data-settings-row=""
              className="flex items-center justify-between gap-4 py-3"
            >
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <div className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border bg-card text-foreground">
                  <AgentIcon
                    agent={agent.id}
                    label={agent.name}
                    icon={customAcpAgentIcon(agent)}
                    size={16}
                  />
                </div>
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-sm font-medium text-foreground">
                      {agent.name}
                    </span>
                    <Badge variant="referenceLabel">
                      {t('settings.chat.customCli.terminalBadge', 'Terminal')}
                    </Badge>
                    {hookLabel ? <Badge variant="accountTag">{hookLabel}</Badge> : null}
                  </div>
                  <div
                    className="truncate font-mono text-xs text-muted-foreground"
                    title={commandLine}
                  >
                    {commandLine}
                  </div>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t('settings.chat.customAcp.editAria', 'Edit {{name}}', {
                        name: agent.name
                      })}
                      onClick={() => onEdit(agent)}
                    >
                      <Pencil className="size-3.5" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>{t('common.edit', 'Edit')}</TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t('settings.chat.customAcp.removeAria', 'Remove {{name}}', {
                        name: agent.name
                      })}
                      onClick={async () => {
                        if (await confirmRemoval(agent.name)) {
                          void controller.removeAgent(agent)
                        }
                      }}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>{t('common.remove', 'Remove')}</TooltipContent>
                </Tooltip>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
