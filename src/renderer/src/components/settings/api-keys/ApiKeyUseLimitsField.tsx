// @protected-copy scope=file
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import {
  API_KEY_DAILY_LIMIT_MAX,
  API_KEY_HTTP_METHODS
} from '../../../../../shared/api-keys/api-key-use-limits'
import { withApiKeyMethod, type ApiKeyDraft } from './api-key-draft'

type LimitsDraft = Pick<ApiKeyDraft, 'methods' | 'limited' | 'dailyLimit'>

/**
 * Which methods agents may send with the key, and how many uses a day a bot allowed without asking
 * gets before each further use asks. `usedToday` is null for a key not saved yet.
 */
export function ApiKeyUseLimitsField({
  draft,
  usedToday,
  onChange
}: {
  draft: LimitsDraft
  usedToday: number | null
  onChange: (next: Partial<LimitsDraft>) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <div className="space-y-1.5">
        <Label>{t('settings.apiKeys.form.methods', 'Methods agents may send')}</Label>
        <div className="flex flex-wrap gap-x-4 gap-y-1.5">
          {API_KEY_HTTP_METHODS.map((method) => (
            <label key={method} className="flex items-center gap-1.5 font-mono text-xs">
              <Checkbox
                checked={draft.methods.includes(method)}
                onCheckedChange={(checked) =>
                  onChange({ methods: withApiKeyMethod(draft.methods, method, checked === true) })
                }
              />
              {method}
            </label>
          ))}
        </div>
        <p className="text-2xs text-muted-foreground">
          {t(
            'settings.apiKeys.form.methodsHint',
            "For `orca http --key` and programs' requests through Orca. Orca refuses any other method without asking you. PUT, PATCH and DELETE change or remove data."
          )}
        </p>
      </div>
      <div className="space-y-1.5">
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={draft.limited}
              onCheckedChange={(checked) => onChange({ limited: checked === true })}
            />
            {t('settings.apiKeys.form.dailyLimit', 'Daily limit')}
          </label>
          {draft.limited ? (
            <Input
              className="h-7 w-28"
              type="number"
              inputMode="numeric"
              min={1}
              max={API_KEY_DAILY_LIMIT_MAX}
              step={1}
              aria-label={t('settings.apiKeys.form.dailyLimitValue', 'Uses a day')}
              value={draft.dailyLimit}
              onChange={(event) => onChange({ dailyLimit: event.target.value })}
            />
          ) : null}
        </div>
        <p className="text-2xs text-muted-foreground">
          {t(
            'settings.apiKeys.form.dailyLimitHint',
            "Every use of the key counts. Up to this many a day, bots allowed below and programs using the key through Orca go without asking you. Past it, Orca asks you before each `orca http --key` request and refuses programs' requests until midnight."
          )}
          {usedToday !== null
            ? ` ${t('settings.apiKeys.form.usedToday', 'Used today: {{count}}.', { count: usedToday })}`
            : ''}
        </p>
      </div>
    </>
  )
}
