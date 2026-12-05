import React, { useEffect, useState } from 'react'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { openOwnedHttpLink } from '@/lib/browser/navigation/http-link-routing'
import { BotAppBrandLogo } from '../apps/BotAppBrandLogo'
import { botHostHas } from '@/lib/bot-host-status'
import {
  BOTS_FEISHU_GROUP_CAPABILITY,
  BOTS_FEISHU_SDK_CAPABILITY
} from '../../../../../shared/bot-runtime-capabilities'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import {
  FEISHU_CLI_MISSING,
  FeishuDmAllowlist,
  FeishuGroupPolicy,
  type FeishuLocalState,
  type FeishuRefusal
} from '../../../../../shared/bots/feishu-local'
import { feishuSetupStatus } from './feishu-setup-status'
import { BotFeishuRulesFields } from './BotFeishuRulesFields'
import { BotFeishuRefusedSource } from './BotFeishuRefusedSource'
import { BotFeishuConnectFields, type FeishuConnectMethod } from './BotFeishuConnectFields'
import { BotFeishuQrSetup } from './BotFeishuQrSetup'
import { BotFeishuPairingFields } from './BotFeishuPairingFields'
import { feishuCall, feishuSourceOwner, useFeishuState } from './feishu-local-client'

function feishuIds(value: string): string[] {
  return [...new Set(value.split(/[\s,，]+/).filter(Boolean))]
}

function feishuIdText(ids: readonly string[] | undefined): string {
  return (ids ?? []).join('\n')
}

export function BotFeishuSetup({
  bot,
  onClose
}: {
  bot: Bot
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const state = useFeishuState(bot)
  const [createCommand] = useState(
    () =>
      `lark-cli config init --new --name orca-feishu-${createNonSecureContextUuid().slice(0, 8)} --brand feishu`
  )
  const sdkAvailable = botHostHas(bot.hostId, BOTS_FEISHU_SDK_CAPABILITY)
  const [method, setMethod] = useState<FeishuConnectMethod>(sdkAvailable ? 'qr' : 'cli')
  const [appId, setAppId] = useState('')
  const [secret, setSecret] = useState('')
  const [dmText, setDmText] = useState('')
  const [chatText, setChatText] = useState('')
  const [senderText, setSenderText] = useState('')
  const [cliMissing, setCliMissing] = useState(false)
  const [profiles, setProfiles] = useState<string[]>([])
  const [selected, select] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const [saved, setSaved] = useState(false)
  const [rulesLoaded, setRulesLoaded] = useState(false)
  const sourceOwner = feishuSourceOwner(bot)
  const off = state?.status === 'off'
  const sdk = off ? sdkAvailable && method === 'sdk' : state?.method === 'sdk'
  const appMethod = off ? sdkAvailable && method !== 'cli' : state?.method === 'sdk'
  const qrMethod = off && sdkAvailable && method === 'qr'
  const groupAvailable = appMethod && botHostHas(bot.hostId, BOTS_FEISHU_GROUP_CAPABILITY)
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
    if (rulesLoaded || !state) {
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
  useEffect(() => {
    if (!off || method !== 'cli') {
      return
    }
    let alive = true
    void feishuCall<string[]>(bot, 'profiles', {})
      .then((names) => {
        if (alive) {
          setCliMissing(false)
          setProfiles(names)
          select((p) => (names.includes(p) ? p : names.length === 1 ? names[0]! : ''))
          setError(false)
        }
      })
      .catch((cause: unknown) => {
        if (alive) {
          const missing = cause instanceof Error && cause.message.includes(FEISHU_CLI_MISSING)
          setCliMissing(missing)
          setProfiles([])
          select('')
          setError(!missing)
        }
      })
    return () => {
      alive = false
    }
  }, [bot, method, off, refresh])
  const connect = async (): Promise<void> => {
    if (!dm.success) {
      setError(true)
      return
    }
    setBusy(true)
    setError(false)
    setSaved(false)
    try {
      await feishuCall(
        bot,
        'connect',
        sdk
          ? {
              botId: bot.id,
              appId: appId.trim(),
              appSecret: secret,
              dmAllowlist: dm.data,
              ...(group?.success ? { group: group.data } : {})
            }
          : { botId: bot.id, profile: selected, dmAllowlist: dm.data }
      )
      setSecret('')
    } catch {
      setError(true)
    }
    setBusy(false)
  }
  const disconnect = async (): Promise<void> => {
    setBusy(true)
    setError(false)
    setSaved(false)
    try {
      await feishuCall(bot, 'remove', { botId: bot.id })
    } catch {
      setError(true)
    }
    setBusy(false)
  }
  const saveRules = async (): Promise<void> => {
    if (!dm.success || group?.success === false) {
      setError(true)
      return
    }
    setBusy(true)
    setError(false)
    setSaved(false)
    try {
      const next = await feishuCall<FeishuLocalState>(bot, 'updateRules', {
        botId: bot.id,
        dmAllowlist: dm.data,
        group: group?.success ? group.data : null
      })
      fillRules(next)
      setSaved(true)
    } catch {
      setError(true)
    }
    setBusy(false)
  }
  const allowRefused = async (refused: FeishuRefusal): Promise<void> => {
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
      setError(true)
      return
    }
    setBusy(true)
    setError(false)
    setSaved(false)
    try {
      const next = await feishuCall<FeishuLocalState>(bot, 'updateRules', {
        botId: bot.id,
        dmAllowlist: nextDm.data,
        group: nextGroup?.success ? nextGroup.data : null
      })
      fillRules(next)
      setSaved(true)
    } catch {
      setError(true)
    }
    setBusy(false)
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose()
        }
      }}
    >
      <DialogContent surface="security" aria-describedby={undefined} scrollable>
        <div className="flex items-center gap-2">
          <BotAppBrandLogo app={{ id: 'feishu-local' }} />
          <DialogTitle>{t('bots.feishu.title', 'Feishu on this host')}</DialogTitle>
        </div>
        <BotFeishuConnectFields
          off={off}
          sdkAvailable={sdkAvailable}
          method={method}
          onMethod={(value) => {
            setMethod(value)
            setError(false)
            setSecret('')
          }}
          sdk={sdk}
          appId={appId}
          onAppId={setAppId}
          secret={secret}
          onSecret={setSecret}
          profiles={profiles}
          selected={selected}
          onSelected={select}
          createCommand={createCommand}
          busy={busy}
          onError={() => setError(true)}
        />
        {qrMethod ? (
          <BotFeishuQrSetup
            bot={bot}
            dmAllowlist={dm.success ? dm.data : null}
            group={group?.success ? group.data : null}
            disabled={busy || rulesInvalid}
            onOpen={(url) => openOwnedHttpLink(url, { sourceOwner, forceSystemBrowser: true })}
          />
        ) : null}
        {off && qrMethod ? null : (
          <p className="text-sm text-muted-foreground" role="status">
            {state
              ? feishuSetupStatus(
                  t,
                  off && method === 'cli' && cliMissing ? 'cli-missing' : state.status,
                  {
                    sdk: appMethod,
                    off,
                    groupEnabled: Boolean(state.group)
                  }
                )
              : state === null
                ? t('bots.feishu.hostError', 'Could not read the bot’s host.')
                : t('bots.feishu.loading', 'Checking the host…')}
          </p>
        )}
        {state?.status === 'awaiting-pair' ? (
          <BotFeishuPairingFields
            bot={bot}
            appId={state.appId}
            sourceOwner={sourceOwner}
            onError={() => setError(true)}
          />
        ) : null}
        {state ? (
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
            disabled={busy}
            dmInvalid={dm.success === false}
            groupInvalid={group?.success === false}
            showGroup={groupAvailable}
          />
        ) : null}
        {!off && state ? (
          <div className="flex items-center justify-end gap-2">
            {saved && !busy ? (
              <p className="text-xs text-muted-foreground">
                {t('bots.feishu.rulesSaved', 'Access rules saved.')}
              </p>
            ) : null}
            <Button disabled={busy || rulesInvalid} onClick={() => void saveRules()}>
              {t('bots.feishu.saveRules', 'Save rules')}
            </Button>
          </div>
        ) : null}
        {!off && state ? (
          <BotFeishuRefusedSource
            refused={state.lastRefused}
            disabled={busy}
            onAllow={(refused) => void allowRefused(refused)}
          />
        ) : null}
        {off ? (
          <p className="text-xs text-muted-foreground">
            {t(
              'bots.feishu.scopes',
              'Enable long connections and the Receive message event. Publish app permissions to read DMs, reply as the bot and upload IM files.'
            )}
          </p>
        ) : null}
        {state?.pairingText ? (
          <div className="space-y-2">
            <code className="block select-all break-all rounded-md bg-muted p-2 text-xs">
              {state.pairingText}
            </code>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  void window.api.ui
                    .writeClipboardText(state.pairingText!)
                    .catch(() => setError(true))
                }
              >
                {t('bots.feishu.copyCode', 'Copy code')}
              </Button>
              {state.appId && /^cli_[a-zA-Z0-9]+$/.test(state.appId) ? (
                <Button
                  size="sm"
                  onClick={() =>
                    openOwnedHttpLink(
                      `https://applink.feishu.cn/client/bot/open?appId=${encodeURIComponent(state.appId!)}`,
                      { sourceOwner, forceSystemBrowser: true }
                    )
                  }
                >
                  {t('bots.feishu.openDm', 'Open Feishu DM')}
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {t(
              'bots.feishu.error',
              'Check the connection method and access rules, then confirm this app is available for this bot.'
            )}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          {off && method === 'cli' ? (
            <Button variant="ghost" onClick={() => setRefresh((n) => n + 1)}>
              {t('bots.feishu.refresh', 'Refresh profiles')}
            </Button>
          ) : null}
          {state && !(off && qrMethod) ? (
            <Button
              variant={off ? 'default' : 'outline'}
              disabled={
                busy ||
                rulesInvalid ||
                (off &&
                  (sdk
                    ? !/^cli_[a-fA-F0-9]{16}$/.test(appId.trim()) ||
                      !/^[\x21-\x7e]{1,256}$/.test(secret)
                    : !selected))
              }
              onClick={() => void (off ? connect() : disconnect())}
            >
              {off
                ? t('bots.feishu.pair', 'Pair my DM')
                : t('bots.feishu.disconnect', 'Disconnect Feishu')}
            </Button>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  )
}
