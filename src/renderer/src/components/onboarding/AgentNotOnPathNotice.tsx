import { ExternalLink } from 'lucide-react'
import { Trans } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import type { AgentCatalogEntry } from '@/lib/agent-catalog/agent-catalog'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'

export function AgentNotOnPathNotice({ agent }: { agent: AgentCatalogEntry }) {
  const t = useTranslate()
  return (
    <div className="flex shrink-0 items-center justify-between gap-3 rounded-lg border border-status-warning-border px-4 py-2.5 text-xs text-muted-foreground">
      <span>
        <Trans
          i18n={i18n}
          defaults={t(
            'auto.components.onboarding.AgentStep.agentNotOnPath',
            "<agent>{{agent}}</agent> isn't on your PATH yet. Orca will set it as your default and you can install it any time.",
            { agent: agent.label }
          )}
          components={{
            agent: <span className="font-medium text-foreground" />
          }}
        />
      </span>
      <Button
        type="button"
        variant="outline"
        size="xs"
        className="shrink-0"
        onClick={(event) => openAppHttpLink(agent.homepageUrl, { event })}
      >
        {t('auto.components.onboarding.AgentStep.9c163bb0e0', 'Install instructions')}
        <ExternalLink className="size-3" />
      </Button>
    </div>
  )
}
