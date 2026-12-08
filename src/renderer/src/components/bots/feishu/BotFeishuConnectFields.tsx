// @protected-copy scope=file
import { Badge } from '@/components/ui/badge'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { useTranslate } from '@/i18n/use-translate'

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
      onValueChange={(value) => onMethod(value === 'cli' ? 'cli' : value === 'qr' ? 'qr' : 'sdk')}
    >
      {qrAvailable ? (
        <RadioGroupItem value="qr" variant="pill">
          {t('bots.feishu.qrMethod', 'Scan with Feishu')}
          <Badge variant="secondary">{t('bots.feishu.recommended', 'Recommended')}</Badge>
        </RadioGroupItem>
      ) : null}
      <RadioGroupItem value="sdk" variant="pill">
        {t('bots.feishu.manualMethod', 'Manual setup')}
      </RadioGroupItem>
      <RadioGroupItem value="cli" variant="pill">
        {t('bots.feishu.cliMethod', 'Local CLI')}
      </RadioGroupItem>
    </RadioGroup>
  )
}
