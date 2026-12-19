import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { AgentSessionMcpPanelState } from '../../../../../shared/agent-session/view/use-agent-session-mcp-panel'

export function showClaudeArtifactsNotice(state: AgentSessionMcpPanelState): boolean {
  return (
    state.result?.status === 'ok' &&
    state.result.claudeArtifactsDisabledBySetting === true &&
    !state.servers.some((server) => server.name.toLowerCase() === 'claude-artifacts')
  )
}

export function NativeChatMcpArtifactsNotice({
  openSettings
}: {
  openSettings?: (() => void) | undefined
}): React.JSX.Element {
  const t = useTranslate()
  const openSettingsLabel = t('components.native-chat.mcp.openChatSettings', 'Open chat settings')
  const nextChat = t(
    'components.native-chat.mcp.claudeArtifactsNextChat',
    'Start a new chat after enabling it.'
  )
  return (
    <li>
      <div className="flex min-h-8 min-w-0 items-center gap-2 pr-2 pl-3">
        <span aria-hidden="true" className="flex size-3 shrink-0 items-center justify-center">
          <span className="size-1.75 rounded-full bg-muted-foreground/40" />
        </span>
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 py-1">
          <span className="font-medium text-foreground">
            {t('components.native-chat.mcp.claudeArtifacts', 'Claude Artifacts')}
          </span>
          <span className="text-muted-foreground">
            {t('components.native-chat.mcp.disabledInChatSettings', 'Disabled in chat settings')}
          </span>
        </span>
        {openSettings ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost-muted"
                size="xs"
                aria-label={`${openSettingsLabel}. ${nextChat}`}
                onClick={openSettings}
              >
                {t('components.native-chat.mcp.settingsAction', 'Settings')}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" align="end" sideOffset={4}>
              {nextChat}
            </TooltipContent>
          </Tooltip>
        ) : null}
      </div>
    </li>
  )
}
