// @protected-copy scope=file
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostHas } from '@/lib/bot-host-status'
import { BOTS_FEISHU_GROUP_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import {
  FeishuDmAllowlist,
  FeishuGroupPolicy,
  type FeishuLocalState,
  type FeishuRefusal
} from '../../../../../shared/bots/feishu-local'
import { feishuCall, feishuSourceOwner } from './feishu-local-client'
import type { Bot } from '../../../../../shared/bot-types'
import { feishuSetupStatus } from './feishu-setup-status'
import { BotFeishuRulesFields } from './BotFeishuRulesFields'
import { BotFeishuRefusedSource } from './BotFeishuRefusedSource'
import { BotFeishuPairingCode, BotFeishuPairingFields } from './BotFeishuPairingFields'
import { feishuIdText, feishuIds } from './feishu-rules-text'

export function BotFeishuDetailsScreen({
  bot,
  state,
  onError,
  onSuccess
}: {
  bot: Bot
  state: FeishuLocalState
  onError: () => void
  onSuccess?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [dmText, setDmText] = useState('')
  const [chatText, setChatText] = useState('')
  const [senderText, setSenderText] = useState('')
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [rulesLoaded, setRulesLoaded] = useState(false)
  const [confirmDisconnect, setConfirmDisconnect] = useState(false)
  const sourceOwner = feishuSourceOwner(bot)
  const appMethod = state.method === 'sdk'
  const groupCapability = useBotHostHas(bot.hostId, BOTS_FEISHU_GROUP_CAPABILITY)
  const groupAvailable = appMethod && groupCapability
  const rulesLocked =
    state.status === 'disconnect-failed' ||
    state.status === 'credentials-required' ||
    state.status === 'expired'
  const dm = FeishuDmAllowlist.safeParse(feishuIds(dmText))
  const group =
    groupAvailable && (chatText.trim() || senderText.trim())
      ? FeishuGroupPolicy.safeParse({
          chatIds: feishuIds(chatText),
          senders: feishuIds(senderText)
        })
      : null
  const rulesInvalid = dm.success === false || group?.success === false

  // Why: load the saved rules once; later refreshes must not overwrite unsaved edits.
  useEffect(() => {
    if (rulesLoaded) {
      return
    }
    setDmText(feishuIdText(state.dmAllowlist))
    setChatText(feishuIdText(state.group?.chatIds))
    setSenderText(feishuIdText(state.group?.senders))
    // oxlint-disable-next-line react-doctor/no-adjust-state-on-prop-change
    setRulesLoaded(true)
  }, [rulesLoaded, state])

  const fillRules = (next: FeishuLocalState): void => {
    setDmText(feishuIdText(next.dmAllowlist))
    setChatText(feishuIdText(next.group?.chatIds))
    setSenderText(feishuIdText(next.group?.senders))
  }
  const disconnect = async (): Promise<void> => {
    setBusy(true)
    setSaved(false)
    try {
      await feishuCall(bot, 'remove', { botId: bot.id })
      onSuccess?.()
    } catch {
      onError()
    }
    setBusy(false)
  }
  const saveRules = async (): Promise<void> => {
    if (rulesLocked || !dm.success || group?.success === false) {
      onError()
      return
    }
    setBusy(true)
    setSaved(false)
    try {
      const next = await feishuCall<FeishuLocalState>(bot, 'updateRules', {
        botId: bot.id,
        dmAllowlist: dm.data,
        group: group?.success ? group.data : null
      })
      fillRules(next)
      setSaved(true)
      onSuccess?.()
    } catch {
      onError()
    }
    setBusy(false)
  }
  const allowRefused = async (refused: FeishuRefusal): Promise<void> => {
    if (rulesLocked) {
      return
    }
    const nextDmText =
      refused.kind === 'dm' ? [...feishuIds(dmText), refused.id].join('\n') : dmText
    const nextChatText =
      refused.kind === 'group' ? [...feishuIds(chatText), refused.id].join('\n') : chatText
    const nextSenderText =
      refused.kind === 'group-sender'
        ? [...feishuIds(senderText), refused.id].join('\n')
        : senderText
    const nextDm = FeishuDmAllowlist.safeParse(feishuIds(nextDmText))
    const nextGroup =
      groupAvailable && (nextChatText.trim() || nextSenderText.trim())
        ? FeishuGroupPolicy.safeParse({
            chatIds: feishuIds(nextChatText),
            senders: feishuIds(nextSenderText)
          })
        : null
    if (!nextDm.success || nextGroup?.success === false) {
      onError()
      return
    }
    setBusy(true)
    setSaved(false)
    try {
      const next = await feishuCall<FeishuLocalState>(bot, 'updateRules', {
        botId: bot.id,
        dmAllowlist: nextDm.data,
        group: nextGroup?.success ? nextGroup.data : null
      })
      fillRules(next)
      setSaved(true)
      onSuccess?.()
    } catch {
      onError()
    }
    setBusy(false)
  }
  return (
    <div className="grid gap-4">
      <p className="text-sm text-muted-foreground" role="status">
        {feishuSetupStatus(t, state.status, {
          sdk: appMethod,
          off: false,
          groupEnabled: Boolean(state.group && state.group.senders.length > 0)
        })}
      </p>
      {state.listenerStatus ? (
        <p className="text-xs text-muted-foreground" role="status">
          {feishuSetupStatus(t, state.listenerStatus, {
            sdk: appMethod,
            off: false,
            groupEnabled: Boolean(state.group && state.group.senders.length > 0)
          })}
        </p>
      ) : null}
      {state.status === 'awaiting-pair' ? (
        <BotFeishuPairingFields
          bot={bot}
          appId={state.appId}
          sourceOwner={sourceOwner}
          onError={onError}
          onSuccess={onSuccess}
        />
      ) : null}
      <BotFeishuRulesFields
        dmAllowlist={dmText}
        groupChatIds={chatText}
        groupSenders={senderText}
        onDmAllowlist={(value) => {
          setDmText(value)
          setSaved(false)
        }}
        onGroupChatIds={(value) => {
          setChatText(value)
          setSaved(false)
        }}
        onGroupSenders={(value) => {
          setSenderText(value)
          setSaved(false)
        }}
        disabled={busy || rulesLocked}
        dmInvalid={dm.success === false}
        groupInvalid={group?.success === false}
        showGroup={groupAvailable}
      />
      <div className="flex items-center justify-end gap-2">
        {saved && !busy ? (
          <p className="text-xs text-muted-foreground">
            {t('bots.feishu.rulesSaved', 'Access rules saved.')}
          </p>
        ) : null}
        <Button disabled={busy || rulesLocked || rulesInvalid} onClick={() => void saveRules()}>
          {t('bots.feishu.saveRules', 'Save rules')}
        </Button>
      </div>
      <BotFeishuRefusedSource
        refused={state.lastRefused}
        disabled={busy || rulesLocked}
        onAllow={(refused) => void allowRefused(refused)}
      />
      <p className="text-xs text-muted-foreground">
        {t(
          'bots.feishu.scopes',
          'Enable long connections and the Receive message event. Publish app permissions to read DMs, reply as the bot, add/remove message reactions and upload IM files. SDK connections mark the original message with the OnIt reaction and usually remove it after the final reply; if removal fails, Orca retries later. Local CLI keeps a text acknowledgement.'
        )}
      </p>
      {state.pairingText ? (
        <BotFeishuPairingCode
          text={state.pairingText}
          appId={state.appId}
          sourceOwner={sourceOwner}
          onError={onError}
        />
      ) : null}
      {confirmDisconnect ? (
        <div className="grid gap-2 rounded-md border p-3">
          <p className="text-sm font-medium">
            {t('bots.feishu.disconnectConfirmTitle', 'Disconnect Feishu?')}
          </p>
          <p className="text-xs text-muted-foreground">
            {t('bots.feishu.disconnectNotice', 'Disconnecting stops Feishu for this bot.')}
          </p>
          <div className="flex justify-end gap-2">
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => setConfirmDisconnect(false)}
            >
              {t('bots.feishu.cancel', 'Cancel')}
            </Button>
            <Button
              variant="destructive"
              size="sm"
              disabled={busy}
              onClick={() => void disconnect()}
            >
              {t('bots.feishu.disconnectConfirmAction', 'Disconnect')}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex justify-end">
          <Button variant="outline" disabled={busy} onClick={() => setConfirmDisconnect(true)}>
            {t('bots.feishu.disconnect', 'Disconnect Feishu')}
          </Button>
        </div>
      )}
    </div>
  )
}
