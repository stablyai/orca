// New bot with Orca Cloud picked: Computer (still switchable back to a computer) beside the fixed
// Agent, in the same grid as BotRunsOnPicker's fields, then Orca Cloud's own fields.
import React from 'react'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { BotComputerPicker } from '../bots/BotComputerPicker'
import type { BotCreateHostChoice } from '../bots/bot-create-hosts'
import { CloudBotAgentField } from './CloudBotAgentField'
import { CloudBotMemberCreateNote } from './CloudBotMemberCreateNote'
import { CloudBotNewBotFields } from './CloudBotNewBotFields'
import type { CloudBotNewBot } from './use-cloud-bot-new-bot'

export function CloudBotRunsOn({
  hostChoice,
  cloud,
  onAddHost
}: {
  hostChoice: BotCreateHostChoice
  cloud: CloudBotNewBot
  onAddHost?: (mode: 'ssh' | 'server') => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2">
        <div className="min-w-0 space-y-1">
          <Label variant="settings">{t('bots.new.computer', 'Host')}</Label>
          <BotComputerPicker
            hostChoice={hostChoice}
            onAddHost={onAddHost}
            cloud={cloud.placement}
          />
        </div>
        <CloudBotAgentField />
      </div>
      {cloud.admin ? <CloudBotNewBotFields form={cloud.form} /> : <CloudBotMemberCreateNote />}
    </>
  )
}
