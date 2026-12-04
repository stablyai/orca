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
  createCommand,
  busy,
  onError
}: {
  off: boolean
  sdkAvailable: boolean
  method: 'sdk' | 'cli'
  onMethod: (value: 'sdk' | 'cli') => void
  sdk: boolean
  appId: string
  onAppId: (value: string) => void
  secret: string
  onSecret: (value: string) => void
  profiles: string[]
  selected: string
  onSelected: (value: string) => void
  createCommand: string
  busy: boolean
  onError: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      {off && sdkAvailable ? (
        <RadioGroup
          layout="inline"
          aria-label={t('bots.feishu.method', 'Connection method')}
          value={method}
          disabled={busy}
          onValueChange={(v) => onMethod(v === 'cli' ? 'cli' : 'sdk')}
        >
          <RadioGroupItem value="sdk" variant="pill">
            {t('bots.feishu.credentials', 'App credentials')}
          </RadioGroupItem>
          <RadioGroupItem value="cli" variant="pill">
            {t('bots.feishu.cliMethod', 'Local CLI')}
          </RadioGroupItem>
        </RadioGroup>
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
      {off && !sdk ? (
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
