import { useState } from 'react'
import { Download, Loader2, LogIn } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import {
  GLOBAL_VAULT_SCOPE,
  type VaultScope
} from '../../../../../shared/agent-secrets/vault-scope'
import { normalizeSecretPathScope } from '../../../../../shared/project/secrets/secret-scope-matching'
import {
  CLI_VAULT_PROVIDERS,
  CLI_VAULT_SUGGESTED_DAILY_LIMIT,
  isCliVaultAccessMode,
  isCliVaultProviderId,
  type CliVaultAccessMode,
  type CliVaultProviderId
} from '../../../../../shared/cli-vault/cli-vault-types'
import {
  CliVaultCustomFields,
  customFormToConfig,
  type CustomCliFormState
} from './CliVaultCustomFields'
import { VaultScopeSelector } from '../secrets-vault/VaultScopeSelector'

const PROVIDER_LABELS: Record<CliVaultProviderId, string> = {
  aws: 'AWS CLI',
  gh: 'GitHub CLI (gh)',
  gcloud: 'Google Cloud (gcloud)',
  sentry: 'Sentry CLI',
  twilio: 'Twilio CLI',
  stripe: 'Stripe CLI',
  eas: 'Expo / EAS CLI',
  vercel: 'Vercel CLI',
  fly: 'Fly.io CLI (flyctl)',
  supabase: 'Supabase CLI',
  kubectl: 'Kubernetes (kubectl)',
  docker: 'Docker CLI',
  custom: 'Custom CLI…'
}

const EMPTY_CUSTOM_FORM: CustomCliFormState = {
  binary: '',
  nativePath: '',
  configEnvVar: '',
  readonlyText: 'list, get, status, whoami',
  deniedText: 'token, configure'
}

type CliVaultAddDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved: () => Promise<void>
}

export function CliVaultAddDialog({
  open,
  onOpenChange,
  onSaved
}: CliVaultAddDialogProps): React.JSX.Element {
  const t = useTranslate()
  const [provider, setProvider] = useState<CliVaultProviderId>('aws')
  const [name, setName] = useState('aws-default')
  const [accountLabel, setAccountLabel] = useState('')
  const [defaultArgsText, setDefaultArgsText] = useState('')
  const [accessMode, setAccessMode] = useState<CliVaultAccessMode>('allow-readonly')
  const [scope, setScope] = useState<VaultScope>(GLOBAL_VAULT_SCOPE)
  const [unlimited, setUnlimited] = useState(true)
  const [dailyLimitText, setDailyLimitText] = useState(String(CLI_VAULT_SUGGESTED_DAILY_LIMIT))
  const [customForm, setCustomForm] = useState<CustomCliFormState>(EMPTY_CUSTOM_FORM)
  const [removeSource, setRemoveSource] = useState(false)
  const [busyMode, setBusyMode] = useState<'import' | 'signin' | null>(null)

  const handleProviderChange = (next: CliVaultProviderId): void => {
    setProvider(next)
    setName(next === 'custom' ? 'my-cli' : `${next}-default`)
  }

  const parseDefaultArgs = (): string[] => defaultArgsText.trim().split(/\s+/).filter(Boolean)

  const resolveDailyLimit = (): { ok: true; value: number | null } | { ok: false } => {
    if (unlimited) {
      return { ok: true, value: null }
    }
    const parsed = Number.parseInt(dailyLimitText.trim(), 10)
    if (!Number.isFinite(parsed) || parsed < 1) {
      toast.error(
        t('settings.cliVault.invalidDailyLimit', 'Daily limit must be a positive number.')
      )
      return { ok: false }
    }
    return { ok: true, value: parsed }
  }

  const hasValidScope = (): boolean => {
    if (scope.kind === 'folder' && !normalizeSecretPathScope(scope.pathScope)) {
      toast.error(
        t(
          'settings.cliVault.invalidFolderScope',
          'Enter a valid relative folder path for folder-scoped profiles.'
        )
      )
      return false
    }
    return true
  }

  const submitImport = async (): Promise<void> => {
    if (!hasValidScope()) {
      return
    }
    const limit = resolveDailyLimit()
    if (!limit.ok) {
      return
    }
    setBusyMode('import')
    try {
      const result = await window.api.cliVault.importFromHost({
        name: name.trim(),
        provider,
        accountLabel: accountLabel.trim() || undefined,
        defaultArgs: parseDefaultArgs(),
        accessMode,
        dailyLimit: limit.value,
        scope,
        ...(provider === 'custom' ? { customConfig: customFormToConfig(customForm) } : {}),
        removeSourceAfterImport: removeSource
      })
      if (!result.ok) {
        toast.error(
          'message' in result
            ? result.message
            : t('settings.cliVault.importFailed', 'Could not import CLI credentials.')
        )
        setBusyMode(null)
        return
      }
      toast.success(
        removeSource
          ? t(
              'settings.cliVault.importedWiped',
              'Sealed {{name}} and removed plaintext home files.',
              { name: result.entry.name }
            )
          : t('settings.cliVault.imported', 'Sealed {{name}} into Orca CLI vault.', {
              name: result.entry.name
            })
      )
      onOpenChange(false)
      await onSaved()
      setBusyMode(null)
    } catch (error) {
      setBusyMode(null)
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }

  const submitSignIn = async (): Promise<void> => {
    if (!hasValidScope()) {
      return
    }
    const limit = resolveDailyLimit()
    if (!limit.ok) {
      return
    }
    setBusyMode('signin')
    try {
      const result = await window.api.cliVault.signIn({
        name: name.trim(),
        provider,
        accountLabel: accountLabel.trim() || undefined,
        defaultArgs: parseDefaultArgs(),
        accessMode,
        dailyLimit: limit.value,
        scope
      })
      if (!result.ok) {
        toast.error(
          'message' in result
            ? result.message
            : t('settings.cliVault.signInFailed', 'CLI sign-in failed.')
        )
        setBusyMode(null)
        return
      }
      toast.success(
        t('settings.cliVault.signedIn', 'Signed in and sealed {{name}}.', {
          name: result.entry.name
        })
      )
      onOpenChange(false)
      await onSaved()
      setBusyMode(null)
    } catch (error) {
      setBusyMode(null)
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !busyMode && onOpenChange(next)}>
      <DialogContent surface="security" className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('settings.cliVault.modalTitle', 'Add vaulted CLI profile')}</DialogTitle>
        </DialogHeader>
        <div className="scrollbar-sleek max-h-[75vh] space-y-3 overflow-y-auto pr-1 text-sm">
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">
              {t('settings.cliVault.providerLabel', 'CLI provider')}
            </label>
            <Select
              value={provider}
              onValueChange={(value) => {
                if (isCliVaultProviderId(value)) {
                  handleProviderChange(value)
                }
              }}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CLI_VAULT_PROVIDERS.map((id) => (
                  <SelectItem key={id} value={id}>
                    {PROVIDER_LABELS[id]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {provider === 'custom' ? (
            <CliVaultCustomFields
              value={customForm}
              onChange={setCustomForm}
              disabled={busyMode !== null}
            />
          ) : null}
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">
              {t('settings.cliVault.profileNameLabel', 'Profile name')}
            </label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('settings.cliVault.profileNamePlaceholder', 'acme-aws')}
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">
              {t('settings.cliVault.accountLabel', 'Account label (optional)')}
            </label>
            <Input
              value={accountLabel}
              onChange={(e) => setAccountLabel(e.target.value)}
              placeholder={t('settings.cliVault.accountPlaceholder', 'Production / alice@acme.com')}
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">
              {t('settings.cliVault.defaultFlagsLabel', 'Default flags (optional)')}
            </label>
            <Input
              value={defaultArgsText}
              onChange={(e) => setDefaultArgsText(e.target.value)}
              placeholder={t(
                'settings.cliVault.defaultFlagsPlaceholder',
                '--profile Production --region us-east-1'
              )}
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">
              {t('settings.cliVault.agentAccessLabel', 'Agent access')}
            </label>
            <Select
              value={accessMode}
              onValueChange={(value) => {
                if (isCliVaultAccessMode(value)) {
                  setAccessMode(value)
                }
              }}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="allow-readonly">
                  {t(
                    'settings.cliVault.modeAllowReadonly',
                    'Allow read-only commands, ask for mutations'
                  )}
                </SelectItem>
                <SelectItem value="ask">
                  {t('settings.cliVault.modeAsk', 'Ask every time')}
                </SelectItem>
                <SelectItem value="never">
                  {t('settings.cliVault.modeNever', 'Never allow agents')}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
          <VaultScopeSelector value={scope} onChange={setScope} disabled={busyMode !== null} />
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground">
              {t('settings.cliVault.dailyLimitLabel', 'Daily call limit')}
            </label>
            <div className="flex items-center gap-3">
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={unlimited}
                  onChange={(e) => setUnlimited(e.target.checked)}
                  disabled={busyMode !== null}
                />
                {t('settings.cliVault.noLimit', 'No daily limit')}
              </label>
              {!unlimited ? (
                <Input
                  type="number"
                  min={1}
                  className="h-8 w-28"
                  value={dailyLimitText}
                  onChange={(e) => setDailyLimitText(e.target.value)}
                  disabled={busyMode !== null}
                />
              ) : null}
            </div>
          </div>
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={removeSource}
              onChange={(e) => setRemoveSource(e.target.checked)}
            />
            <span>
              {t(
                'settings.cliVault.shredSourceLabel',
                'Shred plaintext credentials from home folder after importing into Orca vault'
              )}
            </span>
          </label>
          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button
              variant="ghost"
              disabled={busyMode !== null}
              onClick={() => onOpenChange(false)}
            >
              {t('common.cancel', 'Cancel')}
            </Button>
            {provider !== 'custom' ? (
              <Button
                variant="secondary"
                disabled={busyMode !== null || !name.trim()}
                onClick={() => void submitSignIn()}
              >
                {busyMode === 'signin' ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <LogIn className="size-3.5" />
                )}
                {t('settings.cliVault.signInOauth', 'Sign in (OAuth)')}
              </Button>
            ) : null}
            <Button
              disabled={
                busyMode !== null ||
                !name.trim() ||
                (provider === 'custom' &&
                  (!customForm.binary.trim() || !customForm.nativePath.trim()))
              }
              onClick={() => void submitImport()}
            >
              {busyMode === 'import' ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Download className="size-3.5" />
              )}
              {t('settings.cliVault.importFromHome', 'Import from home')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
