// @protected-copy scope=file
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostHas } from '@/lib/bot-host-status'
import { useStableBotRef } from '@/lib/bot-hosts'
import { openOwnedHttpLink } from '@/lib/browser/navigation/http-link-routing'
import { BOTS_FEISHU_SDK_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import {
  FEISHU_APP_ALREADY_CONNECTED,
  FEISHU_APP_ID,
  FEISHU_CLI_MISSING,
  type FeishuLocalState
} from '../../../../../shared/bots/feishu-local'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { Bot } from '../../../../../shared/bot-types'
import { BotFeishuMethodPicker, type FeishuConnectMethod } from './BotFeishuConnectFields'
import { BotFeishuQrSetup } from './BotFeishuQrSetup'
import { feishuCall, feishuSourceOwner } from './feishu-local-client'

const APP_SECRET = /^[\x21-\x7e]{1,256}$/

export function BotFeishuConnectScreen({
  bot: listedBot,
  state,
  onError,
  onSuccess
}: {
  bot: Bot
  state: FeishuLocalState
  onError: (message?: string) => void
  onSuccess?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const bot = useStableBotRef(listedBot)
  const sdkAvailable = useBotHostHas(bot.hostId, BOTS_FEISHU_SDK_CAPABILITY)
  const qrAvailable = state.qrAvailable !== false
  const [method, setMethod] = useState<FeishuConnectMethod>(
    sdkAvailable && qrAvailable ? 'qr' : sdkAvailable ? 'sdk' : 'cli'
  )
  const [appId, setAppId] = useState('')
  const [secret, setSecret] = useState('')
  const [profiles, setProfiles] = useState<string[]>([])
  const [selected, select] = useState('')
  const [cliMissing, setCliMissing] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [qrAccepted, setQrAccepted] = useState(false)
  const [qrConfirmed, setQrConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)

  const sourceOwner = feishuSourceOwner(bot)
  const sdk = sdkAvailable && method !== 'cli'
  const manual = method === 'sdk'
  const qr = sdkAvailable && qrAvailable && method === 'qr'
  const cli = method === 'cli'

  useEffect(() => {
    if (!cli) {
      return
    }
    let alive = true
    void feishuCall<string[]>(bot, 'profiles', {})
      .then((names) => {
        if (alive) {
          setCliMissing(false)
          setProfiles(names)
          select((p) => (names.includes(p) ? p : names.length === 1 ? names[0]! : ''))
        }
      })
      .catch((cause: unknown) => {
        if (alive) {
          setCliMissing(cause instanceof Error && cause.message.includes(FEISHU_CLI_MISSING))
          setProfiles([])
          select('')
        }
      })
    return () => {
      alive = false
    }
  }, [bot, cli, refresh])

  const choose = (next: FeishuConnectMethod): void => {
    setMethod(next)
    setSecret('')
    setQrAccepted(false)
    setQrConfirmed(false)
  }
  const connect = async (): Promise<void> => {
    setBusy(true)
    try {
      await feishuCall(
        bot,
        'connect',
        sdk
          ? { botId: bot.id, appId: appId.trim(), appSecret: secret }
          : { botId: bot.id, profile: selected }
      )
      onSuccess?.()
    } catch (cause) {
      onError(
        cause instanceof Error && cause.message.includes(FEISHU_APP_ALREADY_CONNECTED)
          ? FEISHU_APP_ALREADY_CONNECTED
          : undefined
      )
    }
    setSecret('')
    setBusy(false)
  }

  const manualReady = FEISHU_APP_ID.test(appId.trim()) && APP_SECRET.test(secret)
  const canConnect = sdk ? manualReady : Boolean(selected)
  return (
    <div className="grid gap-4">
      {sdkAvailable ? (
        <div className="grid gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            {t('bots.feishu.type', 'Type')}
          </span>
          <BotFeishuMethodPicker
            method={method}
            onMethod={choose}
            busy={busy}
            qrAvailable={qrAvailable}
          />
        </div>
      ) : null}
      {sdkAvailable && !qrAvailable ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'bots.feishu.qrStorageUnavailable',
            'Protected credential storage is unavailable on this host, so QR setup is unavailable. Use App credentials instead.'
          )}
        </p>
      ) : null}
      {qr && !qrConfirmed ? (
        <div className="grid gap-2 rounded-md border p-3">
          <p className="text-sm font-medium">
            {t('bots.feishu.qrConfirmTitle', 'Before you scan')}
          </p>
          <p className="text-xs text-muted-foreground">
            {t(
              'bots.feishu.qrConfirmExisting',
              'On your phone you can pick an existing Feishu bot or create a new one. Picking an existing bot may update that app’s developer configuration (permissions and events) and replace its existing settings; Feishu shows the change and asks you to authorize again.'
            )}
          </p>
          <label className="flex items-start gap-2 text-xs">
            <Checkbox
              id="feishu-qr-accept"
              checked={qrAccepted}
              disabled={busy}
              onCheckedChange={(next) => setQrAccepted(next === true)}
            />
            {t('bots.feishu.qrConfirmAccept', 'I understand and want to continue.')}
          </label>
          <div>
            <Button size="sm" disabled={busy || !qrAccepted} onClick={() => setQrConfirmed(true)}>
              {t('bots.feishu.qrShow', 'Show QR code')}
            </Button>
          </div>
        </div>
      ) : null}
      {qr && qrConfirmed ? (
        <BotFeishuQrSetup
          bot={bot}
          dmAllowlist={null}
          group={null}
          autoStart
          disabled={busy}
          onOpen={(url) => openOwnedHttpLink(url, { sourceOwner, forceSystemBrowser: true })}
          onOpenApp={(next) =>
            openOwnedHttpLink(`https://open.feishu.cn/app/${encodeURIComponent(next)}/baseinfo`, {
              sourceOwner,
              forceSystemBrowser: true
            })
          }
          onSuccess={onSuccess}
        />
      ) : null}
      {manual ? (
        <div className="grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="feishu-app-id">{t('bots.feishu.appId', 'App ID')}</Label>
            <Input
              id="feishu-app-id"
              autoComplete="off"
              spellCheck={false}
              value={appId}
              onChange={(event) => setAppId(event.target.value)}
              disabled={busy}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="feishu-secret">{t('bots.feishu.appSecret', 'App secret')}</Label>
            <Input
              id="feishu-secret"
              type="password"
              autoComplete="off"
              value={secret}
              onChange={(event) => setSecret(event.target.value)}
              disabled={busy}
            />
          </div>
        </div>
      ) : null}
      {cli ? (
        <>
          <Label htmlFor="feishu-profile">{t('bots.feishu.profile', 'Feishu CLI profile')}</Label>
          <Select value={selected} onValueChange={select} disabled={!profiles.length || busy}>
            <SelectTrigger id="feishu-profile">
              <SelectValue
                placeholder={
                  profiles.length
                    ? t('bots.feishu.selectProfile', 'Choose a profile')
                    : t('bots.feishu.noProfiles', 'No Feishu profile available')
                }
              />
            </SelectTrigger>
            <SelectContent>
              {profiles.map((profile) => (
                <SelectItem value={profile} key={profile}>
                  {profile}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {cliMissing ? (
            <p role="status" className="text-xs text-muted-foreground">
              {t(
                'bots.feishu.cliMissing',
                'Install lark-cli on the computer running this bot, then refresh profiles.'
              )}
            </p>
          ) : null}
          <CreateCommand busy={busy} onError={onError} />
        </>
      ) : null}
      <div className="flex items-center justify-between gap-2">
        {cli ? (
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => setRefresh((n) => n + 1)}
          >
            {t('bots.feishu.refresh', 'Refresh profiles')}
          </Button>
        ) : (
          <span />
        )}
        {!qr ? (
          <Button disabled={busy || !canConnect} onClick={() => void connect()}>
            {t('bots.feishu.connectAction', 'Connect')}
          </Button>
        ) : null}
      </div>
    </div>
  )
}

function CreateCommand({
  busy,
  onError
}: {
  busy: boolean
  onError: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [command] = useState(
    () =>
      `lark-cli config init --new --name orca-feishu-${createNonSecureContextUuid().slice(0, 8)} --brand feishu`
  )
  return (
    <>
      <p className="text-xs text-muted-foreground">
        {t(
          'bots.feishu.create',
          'To create a PersonalAgent, run this command on the bot’s computer. Finish the CLI’s browser setup, then refresh profiles.'
        )}
      </p>
      <code className="select-all rounded-md bg-muted p-2 text-xs">{command}</code>
      <Button
        size="sm"
        variant="outline"
        className="justify-self-start"
        disabled={busy}
        onClick={() => void window.api.ui.writeClipboardText(command).catch(() => onError())}
      >
        {t('bots.feishu.copyCommand', 'Copy setup command')}
      </Button>
    </>
  )
}
