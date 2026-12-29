import { useState } from 'react'
import { toast } from 'sonner'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { useTranslate } from '@/i18n/use-translate'
import { refreshBotHost } from '@/lib/bot-catalog'
import { botLarkCalls } from '@/lib/bot-lark-calls'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import type { Bot, BotLarkApp } from '../../../../../shared/bot-types'
import { botErrorMessage } from '../core/bot-presentation'

export function LarkAskPolicy({ bot, app }: { bot: Bot; app: BotLarkApp }) {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const [saving, setSaving] = useState(false)
  const all = app.askPolicy === 'all'
  const everyone = t('bots.lark.policy.all', 'Allow all users')
  const change = async (askPolicy: 'all' | 'allowlist') => {
    if (saving || bot.shareViewer) {
      return
    }
    setSaving(true)
    try {
      if (
        askPolicy === 'all' &&
        !(await confirm({
          title: t('bots.lark.policy.confirm', 'Allow all users to ask {{name}}?', {
            name: bot.name
          }),
          description: t(
            'bots.lark.policy.risk',
            'Anyone who can reach this app can ask the bot to use its tools and may see private data in replies. Approval and management permissions stay unchanged.'
          ),
          confirmLabel: everyone,
          confirmVariant: 'destructive'
        }))
      ) {
        return
      }
      const result = await botLarkCalls(bot.hostId).setAskPolicy({
        botId: bot.id,
        appId: app.appId,
        askPolicy
      })
      if (!result.ok) {
        toast.error(
          t(
            'bots.lark.policy.failed',
            'Policy was not saved. Update Orca on the host and try again.'
          )
        )
        return
      }
      await refreshBotHost(bot.hostId)
    } catch (error) {
      toast.error(botErrorMessage(error))
    } finally {
      setSaving(false)
    }
  }
  return (
    <div>
      <RadioGroup
        layout="inline"
        aria-label={t('bots.whoCanAsk.caption', 'Who can ask')}
        disabled={saving || Boolean(bot.shareViewer)}
        value={all ? 'all' : 'allowlist'}
        onValueChange={(value) => void change(value === 'all' ? 'all' : 'allowlist')}
      >
        <RadioGroupItem value="allowlist" variant="pill">
          {t('bots.lark.policy.allowlist', 'Allowlist')}
        </RadioGroupItem>
        <RadioGroupItem value="all" variant="pill">
          {everyone}
        </RadioGroupItem>
      </RadioGroup>
      {saving ? (
        <p role="status" className="mt-1.5 text-xs text-muted-foreground">
          {t('bots.lark.policy.saving', 'Saving…')}
        </p>
      ) : null}
      {all ? (
        <p className="mt-2 text-xs leading-5 text-muted-foreground">
          {t(
            'bots.lark.policy.note',
            'Anyone who can reach this app can send a direct message or @mention it for each group question. Your allowlist is saved.'
          )}
        </p>
      ) : null}
    </div>
  )
}
