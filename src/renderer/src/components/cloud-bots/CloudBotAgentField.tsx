// New bot → Orca Cloud's Agent field: fixed to the agent new cloud bots run (NEW_CLOUD_BOT_AGENT).
import React from 'react'
import { Label } from '@/components/ui/label'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useTranslate } from '@/i18n/use-translate'
import { botAgentLabel } from '../bots/bot-presentation'
import { NEW_CLOUD_BOT_AGENT } from './cloud-bot-login-provider'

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
        <AgentIcon agent={NEW_CLOUD_BOT_AGENT} size={14} />
        <span className="truncate">{cloudBotHarnessLabel(NEW_CLOUD_BOT_AGENT)}</span>
      </div>
    </div>
  )
}
