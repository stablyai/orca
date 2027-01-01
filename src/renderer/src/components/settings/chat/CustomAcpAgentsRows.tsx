import { Loader2, Pencil, Trash2 } from 'lucide-react'
import { formatCustomAcpArgsText, type CustomAcpAgentConfig } from '#shared/acp/custom-acp-agents'
import { customAcpAgentIcon } from '#shared/acp/custom-acp-agent-icon'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { getHostSettingUnsupportedNote } from '../host-scope/use-host-setting'
import { SETTINGS_GROUP_ROW_BLEED_CLASS } from '../section-layout/SettingsGroup'
import { useConfirmCustomAgentRemoval } from './use-confirm-custom-agent-removal'
import type { CustomAcpAgentsController } from './use-custom-acp-agents'

function registrySourceLabel(agent: CustomAcpAgentConfig, t: Translate): string | null {
  if (!agent.registry) {
    return null
  }
  const { distribution, version } = agent.registry
  if (distribution === 'binary') {
    return t('settings.chat.acpRegistry.rowManaged', 'Managed · v{{version}}', { version })
  }
  return `${distribution} · v${version}`
}

export function CustomAcpAgentsRows({
  id,
  controller,
  embedded = false,
  onEdit
}: {
  id?: string
  controller: CustomAcpAgentsController
  /** When true, renders inline under the unified Installed card and hides when empty. */
  embedded?: boolean
  onEdit: (agent: CustomAcpAgentConfig) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const confirmRemoval = useConfirmCustomAgentRemoval(controller.hostLabel)
  const { setting, agents, availability, hostLabel, registryById, updatingId } = controller

  const emptyAnchor = id ? <div id={id} className="scroll-mt-8" /> : null

  if (setting.state === 'unsupported') {
    return embedded ? (
      emptyAnchor
    ) : (
      <div data-settings-row="" className="py-3 text-settings-detail text-muted-foreground">
        {getHostSettingUnsupportedNote(hostLabel, t)}
      </div>
    )
  }
  if (setting.state === 'error') {
    return (
      <div
        id={id}
        data-settings-row=""
        className="border-t border-border py-3 text-settings-detail text-muted-foreground"
      >
        {t(
          'settings.chat.customAcp.loadFailed',
          'Could not load custom ACP agents from {{host}}.',
          { host: hostLabel }
        )}
      </div>
    )
  }
  if (setting.state === 'loading') {
    return embedded ? (
      emptyAnchor
    ) : (
      <div data-settings-row="" className="py-3 text-settings-detail text-muted-foreground">
        {t('settings.chat.customAcp.loading', 'Loading custom ACP agents…')}
      </div>
    )
  }
  if (agents.length === 0) {
    return embedded ? (
      emptyAnchor
    ) : (
      <div
        data-settings-row=""
        className="flex items-center justify-between gap-4 py-3 text-settings-detail text-muted-foreground"
      >
        <span>
          {t(
            'settings.chat.customAcp.empty',
            'No custom ACP agents configured. Add one from the Official ACP Registry or connect any local ACP CLI to use it in Chat UI.'
          )}
        </span>
      </div>
    )
  }

  return (
    <div id={id} className={embedded ? 'scroll-mt-8 border-t border-border' : undefined}>
      {embedded ? (
        <div
          className={`${SETTINGS_GROUP_ROW_BLEED_CLASS} flex items-center justify-between border-b border-border bg-muted/35 py-2 text-2xs font-semibold tracking-wider text-muted-foreground uppercase`}
        >
          <span>{t('settings.chat.customAcp.addedSubsection', 'Added via ACP · Chat UI')}</span>
          <span className="tabular-nums">{agents.length}</span>
        </div>
      ) : null}
      <div className="divide-y divide-border">
        {agents.map((agent) => {
          const commandLine = [agent.command, formatCustomAcpArgsText(agent.args)]
            .filter(Boolean)
            .join(' ')
          const displayCommand =
            agent.registry?.distribution === 'binary'
              ? [
                  agent.command.split(/[\\/]/).pop() || agent.command,
                  formatCustomAcpArgsText(agent.args)
                ]
                  .filter(Boolean)
                  .join(' ')
              : commandLine
          const status =
            availability?.state === 'received' ? availability.byAgent.get(agent.id) : undefined
          const program = status?.chatProgram
          const sourceLabel = registrySourceLabel(agent, t)
          const latestEntry = agent.registry ? registryById.get(agent.registry.id) : undefined
          const updateVersion =
            agent.registry && latestEntry && latestEntry.version !== agent.registry.version
              ? latestEntry.version
              : null
          const isUpdating = updatingId === agent.id

          return (
            <div key={agent.id} className="flex items-center justify-between gap-4 py-3">
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border/50 bg-background/50">
                  <AgentIcon
                    agent={agent.id}
                    label={agent.name}
                    icon={customAcpAgentIcon(agent)}
                    size={16}
                  />
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-sm font-medium">{agent.name}</span>
                    {program === 'available' ? (
                      <Badge variant="accountTag">
                        {t('settings.chat.customAcp.statusReady', 'Ready')}
                      </Badge>
                    ) : program === 'missing' ? (
                      <Badge variant="accountAttentionTag">
                        {t('settings.chat.customAcp.statusNotFound', 'Not found')}
                      </Badge>
                    ) : null}
                    {sourceLabel ? <Badge variant="referenceLabel">{sourceLabel}</Badge> : null}
                  </div>
                  <div
                    title={commandLine}
                    className="mt-0.5 truncate font-mono text-xs text-muted-foreground"
                  >
                    {displayCommand}
                  </div>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {embedded ? (
                  <Badge variant="comingSoon">
                    {t('settings.appearance.chat.title', 'Chat UI')}
                  </Badge>
                ) : null}
                {updateVersion ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="pill"
                    disabled={updatingId !== null}
                    onClick={() => void controller.updateRegistryAgent(agent)}
                  >
                    {isUpdating ? <Loader2 className="size-3 animate-spin" /> : null}
                    {t('settings.chat.acpRegistry.updateTo', 'Update to v{{version}}', {
                      version: updateVersion
                    })}
                  </Button>
                ) : null}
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
                  <TooltipContent side="top" sideOffset={4}>
                    {t('settings.chat.customAcp.editTooltip', 'Edit')}
                  </TooltipContent>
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
                  <TooltipContent side="top" sideOffset={4}>
                    {t('settings.chat.customAcp.removeTooltip', 'Remove')}
                  </TooltipContent>
                </Tooltip>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
