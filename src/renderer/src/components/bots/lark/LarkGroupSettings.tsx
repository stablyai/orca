import React, { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { updateBot } from '@/lib/bot-catalog'
import {
  effectiveLarkGroupSettings,
  type Bot,
  type BotLarkApp,
  type BotLarkLink
} from '#shared/bot-types'
import { botErrorMessage } from '../core/bot-presentation'
import { LarkGroupPicker } from './LarkGroupPicker'

type Rule = NonNullable<BotLarkLink['groupRules']>[number]

type Draft = Rule | NonNullable<BotLarkLink['groupDefaults']>

export function LarkGroupSettings({
  bot,
  app,
  service
}: {
  bot: Bot
  app: BotLarkApp
  service: string
}): React.JSX.Element {
  const t = useTranslate()
  const { appId } = app
  const link = bot.larkApps?.find((item) => item.appId === appId)
  const rules = link?.groupRules ?? []
  const defaults = effectiveLarkGroupSettings(link)
  const title = t('bots.lark.groupRules.defaults', 'All regular groups')
  const triggers: [string, string] = [
    t('bots.lark.groupRules.mentions', 'Mentions only'),
    t('bots.lark.groupRules.withoutMention', 'Respond without @mention')
  ]
  const inherited = t('bots.lark.groupRules.inherit', 'Default ({{value}})', {
    value: triggers[defaults.allText ? 1 : 0]
  })
  const summary = (item: Draft) =>
    item.allText === undefined ? inherited : triggers[item.allText ? 1 : 0]
  const [editing, setEditing] = useState<Draft | 'pick' | null>(null)
  const [saving, setSaving] = useState(false)
  async function save(rule: Draft) {
    setSaving(true)
    try {
      const saved = await updateBot(bot, {
        setLarkGroupRule: 'chatId' in rule ? { appId, rule } : { appId, defaults: rule }
      })
      const savedLink = saved.larkApps?.find((item) => item.appId === appId)
      const actual =
        'chatId' in rule
          ? savedLink?.groupRules?.find((item) => item.chatId === rule.chatId)
          : savedLink?.groupDefaults
      if (!savedLink || actual?.allText !== rule.allText) {
        toast.error(
          t('bots.lark.groupRules.unsupported', 'This host could not save the group settings.')
        )
      } else {
        setEditing(null)
      }
    } catch (error) {
      toast.error(botErrorMessage(error))
    }
    setSaving(false)
  }
  const cancel = (
    <Button size="xs" variant="ghost" disabled={saving} onClick={() => setEditing(null)}>
      {t('bots.lark.groupRules.cancel', 'Cancel')}
    </Button>
  )
  return (
    <section className="mt-3 space-y-2 border-t pt-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium">{t('bots.lark.groupRules.title', 'Group messages')}</span>
        {!editing ? (
          <Button size="xs" variant="outline" onClick={() => setEditing('pick')}>
            {t('bots.lark.groupRules.choose', 'Choose group')}
          </Button>
        ) : (
          cancel
        )}
      </div>
      {editing === 'pick' ? (
        <LarkGroupPicker
          bot={bot}
          app={app}
          service={service}
          configuredChatIds={new Set(rules.map((item) => item.chatId))}
          onPick={({ chatId, chatName }) =>
            setEditing(
              rules.find((item) => item.chatId === chatId) ?? {
                chatId,
                name: chatName
              }
            )
          }
        />
      ) : editing ? (
        <div className="space-y-2">
          <div className="break-all font-medium">
            {'chatId' in editing ? editing.name || editing.chatId : title}
          </div>
          <p className="leading-5 text-muted-foreground">
            {t(
              'bots.lark.groupRules.help',
              'Who can ask still applies. To respond without a mention, the app needs group message access.'
            )}
          </p>
          <Select
            disabled={saving}
            value={editing.allText === undefined ? 'inherit' : String(editing.allText)}
            onValueChange={(value) => {
              const allText = value === 'true'
              setEditing(
                'chatId' in editing
                  ? { ...editing, allText: value === 'inherit' ? undefined : allText }
                  : { allText }
              )
            }}
          >
            <SelectTrigger
              aria-label={t('bots.lark.groupRules.trigger', 'Respond to')}
              className="w-full"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {'chatId' in editing ? <SelectItem value="inherit">{inherited}</SelectItem> : null}
              <SelectItem value="false">{triggers[0]}</SelectItem>
              <SelectItem value="true">{triggers[1]}</SelectItem>
            </SelectContent>
          </Select>
          <div className="flex justify-end gap-2">
            <Button size="xs" disabled={saving} onClick={() => void save(editing)}>
              {t('bots.lark.groupRules.save', 'Save')}
            </Button>
          </div>
        </div>
      ) : (
        <>
          <button
            type="button"
            onClick={() => setEditing(defaults)}
            className="flex w-full flex-col items-start rounded-md bg-muted px-2 py-2 text-left hover:bg-accent"
          >
            <span className="font-medium">{title}</span>
            <span className="text-muted-foreground">{summary(defaults)}</span>
          </button>
          {rules.map((rule) => (
            <button
              type="button"
              key={rule.chatId}
              onClick={() => setEditing(rule)}
              className="flex w-full flex-col items-start rounded-md border px-2 py-1.5 text-left hover:bg-accent"
            >
              <span className="max-w-full truncate font-medium">{rule.name || rule.chatId}</span>
              <span className="text-muted-foreground">{summary(rule)}</span>
            </button>
          ))}
        </>
      )}
    </section>
  )
}
