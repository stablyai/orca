import { useTranslate } from '@/i18n/use-translate'
import { cliLoginLabel } from '#shared/agent-accounts/cli-login-label'
import { getProviderDisplayName } from '#shared/agent-usage/display/usage-provider-windows'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'

export function CliLoginTitle({ provider }: { provider: 'claude' | 'codex' }): React.JSX.Element {
  const t = useTranslate()
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span>{cliLoginLabel(provider, t)}</span>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {t(
          'accounts.cliLogin.description',
          "The {{agent}} CLI account found on your system. Automatic switching doesn't use it.",
          { agent: getProviderDisplayName(provider) }
        )}
      </TooltipContent>
    </Tooltip>
  )
}
