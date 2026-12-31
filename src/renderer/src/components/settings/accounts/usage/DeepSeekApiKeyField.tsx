import { Loader2, Lock, LockOpen } from 'lucide-react'
import { UnsealedCredentialNotice } from '@/components/provider-accounts/UnsealedCredentialNotice'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useRequiredField } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { DEEPSEEK_ROW_SEARCH_KEYWORDS } from '../accounts-deepseek-search'
import type { useDeepSeekCredentials } from './use-deepseek-credentials'
import {
  deepseekKeyDescription,
  usageCredentialSealedElsewhere,
  usageCredentialUnreadableNotice,
  type UsageCredentialHost
} from './usage-credential-host'

export function DeepSeekApiKeyField({
  host,
  hostNamed,
  credentials,
  credentialEditable,
  detailsUnavailable
}: {
  host: UsageCredentialHost
  hostNamed: boolean
  credentials: ReturnType<typeof useDeepSeekCredentials>
  credentialEditable: boolean
  detailsUnavailable: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { status, apiKeyDraft, setApiKeyDraft, saved, credentialBusy, saveApiKey, clearApiKey } =
    credentials
  const apiKeyField = useRequiredField(apiKeyDraft)
  const apiKeyConfigured = status?.apiKeyConfigured === true
  const unreadableNotice = usageCredentialUnreadableNotice(
    host,
    status?.apiKeyUnreadable,
    t,
    hostNamed
  )
  const keyEditable =
    credentialEditable && !usageCredentialSealedElsewhere(host, status?.apiKeyUnreadable)

  return (
    <SearchableSetting
      title={t('auto.components.settings.DeepSeekAccountsSection.keyTitle', 'API key')}
      description={deepseekKeyDescription(host, t, hostNamed)}
      keywords={DEEPSEEK_ROW_SEARCH_KEYWORDS}
      className="space-y-2 py-3"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Label htmlFor="deepseek-api-key">
            {t('auto.components.settings.DeepSeekAccountsSection.keyTitle', 'API key')}
          </Label>
          {!detailsUnavailable ? (
            <Badge variant={apiKeyConfigured ? 'secondary' : 'outline'}>
              {apiKeyConfigured ? <Lock className="size-3" /> : <LockOpen className="size-3" />}
              {apiKeyConfigured
                ? t('auto.components.settings.DeepSeekAccountsSection.saved', 'Saved')
                : t('auto.components.settings.DeepSeekAccountsSection.notSaved', 'Not saved')}
            </Badge>
          ) : null}
        </div>
      </div>
      <UnsealedCredentialNotice
        protection={status?.apiKeyProtection ?? null}
        credentialName={t('auto.components.settings.DeepSeekAccountsSection.title', 'DeepSeek API')}
      />
      {unreadableNotice ? (
        <p className="text-xs text-muted-foreground">{unreadableNotice}</p>
      ) : null}
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          if (apiKeyField.validate()) {
            void saveApiKey()
          }
        }}
      >
        <Input
          id="deepseek-api-key"
          type="password"
          autoComplete="off"
          disabled={credentialBusy || !keyEditable}
          {...apiKeyField.props}
          value={apiKeyDraft}
          onChange={(e) => {
            saved.clear()
            setApiKeyDraft(e.target.value)
          }}
          placeholder={t(
            'auto.components.settings.DeepSeekAccountsSection.keyPlaceholder',
            'Paste your DeepSeek API key (sk-...)'
          )}
          spellCheck={false}
          className="flex-1"
        />
        <Button
          type="submit"
          size="xs"
          disabled={credentialBusy || !keyEditable}
          className="shrink-0"
        >
          {credentialBusy ? <Loader2 className="size-3 animate-spin" /> : null}
          {apiKeyConfigured
            ? t('auto.components.settings.DeepSeekAccountsSection.replace', 'Replace')
            : t('auto.components.settings.DeepSeekAccountsSection.save', 'Save')}
        </Button>
        {apiKeyConfigured ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => void clearApiKey()}
            disabled={credentialBusy || !credentialEditable}
            className="shrink-0"
          >
            {t('auto.components.settings.DeepSeekAccountsSection.forgetKey', 'Forget key')}
          </Button>
        ) : null}
      </form>
      {apiKeyField.hint}
      {saved.statusRegion}
      <p className="text-xs text-muted-foreground">
        {t(
          'auto.components.settings.DeepSeekAccountsSection.keyHelp',
          'Used read-only against GET api.deepseek.com/user/balance to show your remaining USD or CNY balance.'
        )}
      </p>
    </SearchableSetting>
  )
}
