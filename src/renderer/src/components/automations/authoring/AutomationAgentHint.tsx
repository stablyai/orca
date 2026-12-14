import React from 'react'
import { openHelpLink } from '@/components/sidebar/chrome/help-link-open'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'

export const AUTOMATIONS_DOCS_URL = 'https://orca.dev/docs/cli/automations'

export function AutomationAgentHint({ className }: { className?: string }): React.JSX.Element {
  const t = useTranslate()
  return (
    <p className={cn('text-xs text-muted-foreground', className)} data-automation-agent-hint="">
      {t(
        'auto.components.automations.AutomationAgentHint.hint',
        'You can also ask an AI agent to create or edit automations for you.'
      )}{' '}
      <a
        href={AUTOMATIONS_DOCS_URL}
        className="underline underline-offset-2 hover:text-foreground"
        onClick={(event) => {
          event.preventDefault()
          // Why: an in-app link switches the view and would drop the unsaved automation draft.
          openHelpLink(AUTOMATIONS_DOCS_URL, { event: event.nativeEvent, destination: 'system' })
        }}
      >
        {t('auto.components.automations.AutomationAgentHint.link', 'Scheduled automations docs')}
      </a>
    </p>
  )
}
