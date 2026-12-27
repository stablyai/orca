import { useEffect, useState } from 'react'
import type { Bot, BotLarkApp } from '#shared/bot-types'
import type { LarkOwnerDmSelection, LarkOwnerDmSettings } from '#shared/connector-bot-lark-contract'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { botLarkCalls } from '@/lib/bot-lark-calls'

export function BotLarkOwnerDm({ bot, app }: { bot: Bot; app: BotLarkApp }): React.JSX.Element {
  const t = useTranslate()
  const [settings, setSettings] = useState<LarkOwnerDmSettings | null>(null)
  const [selection, setSelection] = useState<LarkOwnerDmSelection>({ mode: 'independent' })
  const [pending, setPending] = useState(false)
  const [error, setError] = useState(false)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    setError(false)
    let active = true
    void botLarkCalls(bot.hostId)
      .ownerDm({ botId: bot.id, appId: app.appId })
      .then((res) => {
        if (!active) {
          return
        }
        if (res.ok) {
          setError(false)
          setSettings(res.value)
          setSelection(res.value.selection)
        } else {
          setError(true)
        }
      })
      .catch(() => {
        if (active) {
          setError(true)
        }
      })
    return () => {
      active = false
    }
  }, [bot.hostId, bot.id, app.appId, retry])
  const save = async () => {
    setPending(true)
    setError(false)
    try {
      const res = await botLarkCalls(bot.hostId).ownerDm({
        botId: bot.id,
        appId: app.appId,
        selection
      })
      if (res.ok) {
        setSettings(res.value)
        setSelection(res.value.selection)
      } else {
        setError(true)
      }
    } catch {
      setError(true)
    }
    setPending(false)
  }
  const changed = settings && JSON.stringify(settings.selection) !== JSON.stringify(selection)
  return (
    <div className="mt-3 space-y-2 border-t border-border pt-3 text-xs">
      <p className="font-medium text-foreground">
        {t('bots.lark.ownerDm.title', 'Owner DM conversation')}
      </p>
      <p className="leading-5 text-muted-foreground">
        {t(
          'bots.lark.ownerDm.note',
          'For your ordinary paired DM only. Reuses a real chat and its context; replies and related worker reports return here. Desktop messages and history stay in Orca. Choose Independent to stop routing future DMs here; chats are kept.'
        )}
      </p>
      <Select
        value={selection.mode}
        disabled={!settings || pending}
        onValueChange={(mode) => {
          if (mode === 'home' || mode === 'independent') {
            setSelection({ mode })
          } else {
            setSelection({ mode: 'session', sessionId: '' })
          }
        }}
      >
        <SelectTrigger aria-label={t('bots.lark.ownerDm.title', 'Owner DM conversation')}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="independent">
            {t('bots.lark.ownerDm.independent', 'Independent (default)')}
          </SelectItem>
          <SelectItem value="home">
            {t('bots.lark.ownerDm.home', 'Follow my current Home Chat')}
          </SelectItem>
          <SelectItem value="session">
            {t('bots.lark.ownerDm.session', 'Choose an existing local chat')}
          </SelectItem>
        </SelectContent>
      </Select>
      {selection.mode === 'session' ? (
        <Select
          value={selection.sessionId}
          disabled={pending}
          onValueChange={(sessionId) => setSelection({ mode: 'session', sessionId })}
        >
          <SelectTrigger aria-label={t('bots.lark.ownerDm.chat', 'Local chat')}>
            <SelectValue placeholder={t('bots.lark.ownerDm.choose', 'Choose a chat…')} />
          </SelectTrigger>
          <SelectContent>
            {settings?.sessions.map((chat) => (
              <SelectItem key={chat.sessionId} value={chat.sessionId}>
                {chat.title} · {chat.sessionId.slice(0, 8)}
              </SelectItem>
            ))}
            {selection.sessionId &&
            !settings?.sessions.some((s) => s.sessionId === selection.sessionId) ? (
              <SelectItem value={selection.sessionId} disabled>
                {t('bots.lark.ownerDm.unavailable', 'Selected chat unavailable')}
              </SelectItem>
            ) : null}
          </SelectContent>
        </Select>
      ) : null}
      {selection.mode === 'session' && settings?.sessions.length === 0 ? (
        <p className="text-muted-foreground">
          {t(
            'bots.lark.ownerDm.empty',
            'No eligible open local chats. Open a chat owned by you under this bot.'
          )}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-destructive">
          {t(
            'bots.lark.ownerDm.error',
            'Could not load or save this choice. Check owner pairing and chat access, then reopen these settings.'
          )}
        </p>
      ) : null}
      {error && !settings ? (
        <Button size="xs" variant="outline" onClick={() => setRetry((value) => value + 1)}>
          {t('bots.lark.ownerDm.retry', 'Retry loading')}
        </Button>
      ) : null}
      <Button
        size="xs"
        variant="outline"
        disabled={!changed || pending || (selection.mode === 'session' && !selection.sessionId)}
        onClick={() => void save()}
      >
        {pending
          ? t('bots.lark.ownerDm.saving', 'Saving…')
          : t('bots.lark.ownerDm.save', 'Save choice')}
      </Button>
    </div>
  )
}
