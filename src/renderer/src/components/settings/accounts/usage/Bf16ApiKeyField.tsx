import { Loader2, Lock, LockOpen } from 'lucide-react'
import { UnsealedCredentialNotice } from '@/components/provider-accounts/UnsealedCredentialNotice'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useRequiredField } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { BF16_ROW_SEARCH_KEYWORDS } from '../accounts-bf16-search'
import type { useBf16Credentials } from './use-bf16-credentials'
import {
  bf16KeyDescription,
  usageCredentialSealedElsewhere,
  usageCredentialUnreadableNotice,
  type UsageCredentialHost
} from './usage-credential-host'

export function Bf16ApiKeyField({
  host,
  hostNamed,
  credentials,
  credentialEditable,
  detailsUnavailable
}: {
  host: UsageCredentialHost
  hostNamed: boolean
  credentials: ReturnType<typeof useBf16Credentials>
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
      title={t('auto.components.settings.Bf16AccountsSection.keyTitle', 'API key')}
      description={bf16KeyDescription(host, t, hostNamed)}
      keywords={BF16_ROW_SEARCH_KEYWORDS}
      className="space-y-2 py-3"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Label htmlFor="bf16-api-key">
            {t('auto.components.settings.Bf16AccountsSection.keyTitle', 'API key')}
          </Label>
          {!detailsUnavailable ? (
            <Badge variant={apiKeyConfigured ? 'secondary' : 'outline'}>
              {apiKeyConfigured ? <Lock className="size-3" /> : <LockOpen className="size-3" />}
              {apiKeyConfigured
                ? t('auto.components.settings.Bf16AccountsSection.saved', 'Saved')
                : t('auto.components.settings.Bf16AccountsSection.notSaved', 'Not saved')}
            </Badge>
          ) : null}
        </div>
      </div>
      <UnsealedCredentialNotice
        protection={status?.apiKeyProtection ?? null}
        credentialName={t('auto.components.settings.Bf16AccountsSection.title', 'bf16.ai')}
      />
      {unreadableNotice ? (
        <p className="text-xs text-muted-foreground">{unreadableNotice}</p>
      ) : null}
      <div className="flex gap-2">
        <Input
          id="bf16-api-key"
          type="password"
          disabled={credentialBusy || !keyEditable}
          {...apiKeyField.props}
          value={apiKeyDraft}
          onChange={(e) => {
            saved.clear()
            setApiKeyDraft(e.target.value)
          }}
          placeholder={t(
            'auto.components.settings.Bf16AccountsSection.keyPlaceholder',
            'Paste your bf16.ai API key'
          )}
          spellCheck={false}
          className="flex-1"
        />
        <Button
          size="xs"
          onClick={() => {
            if (apiKeyField.validate()) {
              void saveApiKey()
            }
          }}
          disabled={credentialBusy || !keyEditable}
          className="shrink-0"
        >
          {credentialBusy ? <Loader2 className="size-3 animate-spin" /> : null}
          {apiKeyConfigured
            ? t('auto.components.settings.Bf16AccountsSection.replace', 'Replace')
            : t('auto.components.settings.Bf16AccountsSection.save', 'Save')}
        </Button>
        {apiKeyConfigured ? (
          <Button
            variant="ghost"
            size="xs"
            onClick={() => void clearApiKey()}
            disabled={credentialBusy || !credentialEditable}
            className="shrink-0"
          >
            {t('auto.components.settings.Bf16AccountsSection.forgetKey', 'Forget key')}
          </Button>
        ) : null}
      </div>
      {apiKeyField.hint}
      {saved.statusRegion}
      <p className="text-xs text-muted-foreground">
        {t(
          'auto.components.settings.Bf16AccountsSection.keyHelp',
          'Used read-only against GET api.bf16.ai/v1/me to show your remaining USD balance, tier, and active concurrency.'
        )}
      </p>
    </SearchableSetting>
  )
}
