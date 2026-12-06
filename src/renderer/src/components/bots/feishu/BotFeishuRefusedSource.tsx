// @protected-copy scope=file
import { Button } from '@/components/ui/button'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { FeishuRefusal } from '../../../../../shared/bots/feishu-local'

export function BotFeishuRefusedSource({
  refused,
  disabled,
  onAllow
}: {
  refused: FeishuRefusal | null | undefined
  disabled: boolean
  onAllow: (refused: FeishuRefusal) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  if (!refused) {
    return null
  }
  const source =
    refused.kind === 'dm'
      ? t('bots.feishu.refusedDm', 'Direct message from {{id}}', { id: refused.id })
      : refused.kind === 'group'
        ? t('bots.feishu.refusedGroup', 'Group {{id}}', { id: refused.id })
        : t('bots.feishu.refusedGroupSender', '{{id}} in an allowed group', { id: refused.id })
  const action =
    refused.kind === 'dm'
      ? t('bots.feishu.allowDm', 'Allow this DM')
      : refused.kind === 'group'
        ? t('bots.feishu.allowGroup', 'Allow this group')
        : t('bots.feishu.allowGroupSender', 'Allow this sender')
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-foreground/[0.035] p-2">
      <div className="min-w-0">
        <p className="text-xs font-medium">{t('bots.feishu.lastRefused', 'Last refused source')}</p>
        <p className="truncate text-xs text-muted-foreground">
          {source} · {new Date(refused.at).toLocaleString(intlLocale)}
        </p>
      </div>
      <Button size="sm" variant="outline" disabled={disabled} onClick={() => onAllow(refused)}>
        {action}
      </Button>
    </div>
  )
}
