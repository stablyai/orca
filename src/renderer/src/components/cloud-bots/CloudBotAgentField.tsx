// New bot → Orca Cloud's Agent field: fixed, since Claude Code is the only harness a cloud bot runs.
import React from 'react'
import { Label } from '@/components/ui/label'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useTranslate } from '@/i18n/use-translate'
import { botAgentLabel } from '../bots/bot-presentation'

/** The harness a cloud bot runs (DESIGN 13.20), named as New bot's Agent field names it. */
export function cloudBotHarnessLabel(agent: string): string {
  return agent === 'codex' ? botAgentLabel('codex') : botAgentLabel('claude')
}

export function CloudBotAgentField(): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="min-w-0 space-y-1">
      <Label variant="settings">{t('bots.new.agent', 'Agent')}</Label>
      <div className="flex h-9 items-center gap-2 rounded-md border border-input bg-muted/30 px-3 text-sm">
        <AgentIcon agent="claude" size={14} />
        <span className="truncate">{botAgentLabel('claude')}</span>
      </div>
    </div>
  )
}
