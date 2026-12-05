import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'

export type FeishuConnectMethod = 'qr' | 'sdk' | 'cli'

export function BotFeishuMethodPicker({
  method,
  onMethod,
  busy,
  qrAvailable = true
}: {
  method: FeishuConnectMethod
  onMethod: (value: FeishuConnectMethod) => void
  busy: boolean
  qrAvailable?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <RadioGroup
      layout="inline"
      aria-label={t('bots.feishu.method', 'Connection method')}
      value={method}
      disabled={busy}
      onValueChange={(v) => onMethod(v === 'cli' ? 'cli' : v === 'qr' ? 'qr' : 'sdk')}
    >
      {qrAvailable ? (
        <RadioGroupItem value="qr" variant="pill">
          {t('bots.feishu.qrMethod', 'Scan with Feishu')}
        </RadioGroupItem>
      ) : null}
      <RadioGroupItem value="sdk" variant="pill">
        {t('bots.feishu.credentials', 'App credentials')}
      </RadioGroupItem>
      <RadioGroupItem value="cli" variant="pill">
        {t('bots.feishu.cliMethod', 'Local CLI')}
      </RadioGroupItem>
    </RadioGroup>
  )
}

export function BotFeishuConnectFields({
  off,
  sdkAvailable,
  method,
  onMethod,
  sdk,
  appId,
  onAppId,
  secret,
  onSecret,
  profiles,
  selected,
  onSelected,
  busy,
  onError,
  qrAvailable = true
}: {
  off: boolean
  sdkAvailable: boolean
  method: FeishuConnectMethod
  onMethod: (value: FeishuConnectMethod) => void
  sdk: boolean
  appId: string
  onAppId: (value: string) => void
  secret: string
  onSecret: (value: string) => void
  profiles: string[]
  selected: string
  onSelected: (value: string) => void
  busy: boolean
  onError: () => void
  qrAvailable?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [createCommand] = useState(
    () =>
      `lark-cli config init --new --name orca-feishu-${createNonSecureContextUuid().slice(0, 8)} --brand feishu`
  )
  return (
    <>
      {off && sdkAvailable ? (
        <BotFeishuMethodPicker
          method={method}
          onMethod={onMethod}
          busy={busy}
          qrAvailable={qrAvailable}
        />
      ) : null}
      {off && sdkAvailable && !qrAvailable ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'bots.feishu.qrStorageUnavailable',
            'Protected credential storage is unavailable on this host, so QR setup is unavailable. Use App credentials instead.'
          )}
        </p>
      ) : null}
      {off && sdk ? (
        <div className="grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="feishu-app-id">{t('bots.feishu.appId', 'App ID')}</Label>
            <Input
              id="feishu-app-id"
              autoComplete="off"
              spellCheck={false}
              value={appId}
              onChange={(e) => onAppId(e.target.value)}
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
              onChange={(e) => onSecret(e.target.value)}
              disabled={busy}
            />
          </div>
        </div>
      ) : null}
      {off && method === 'cli' ? (
        <>
          <Label htmlFor="feishu-profile">{t('bots.feishu.profile', 'Feishu CLI profile')}</Label>
          <Select value={selected} onValueChange={onSelected} disabled={!profiles.length || busy}>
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
              {profiles.map((p) => (
                <SelectItem value={p} key={p}>
                  {p}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">
            {t(
              'bots.feishu.create',
              'To create a PersonalAgent, run this command on the bot’s computer. Finish the CLI’s browser setup, then refresh profiles.'
            )}
          </p>
          <code className="select-all rounded-md bg-muted p-2 text-xs">{createCommand}</code>
          <Button
            size="sm"
            variant="outline"
            className="justify-self-start"
            onClick={() =>
              void window.api.ui.writeClipboardText(createCommand).catch(() => onError())
            }
          >
            {t('bots.feishu.copyCommand', 'Copy setup command')}
          </Button>
        </>
      ) : null}
    </>
  )
}
