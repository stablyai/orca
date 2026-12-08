import { useState } from 'react'
import { FileLock2, Loader2, RefreshCw } from 'lucide-react'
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
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { apiKeyUsesToday } from '../../../../../shared/api-keys/api-key-use-limits'
import {
  GLOBAL_VAULT_SCOPE,
  type VaultScope
} from '../../../../../shared/agent-secrets/vault-scope'
import { normalizeSecretPathScope } from '../../../../../shared/project/secrets/secret-scope-matching'
import {
  isCliVaultAccessMode,
  type CliVaultAccessMode,
  type CliVaultEntry
} from '../../../../../shared/cli-vault/cli-vault-types'
import { SettingsBadge } from '../form-controls/SettingsFormControls'
import {
  CliVaultCustomFields,
  customFormToConfig,
  type CustomCliFormState
} from './CliVaultCustomFields'
import { VaultScopeSelector } from '../secrets-vault/VaultScopeSelector'

type CliVaultEditDialogProps = {
  entry: CliVaultEntry
  readAt: number
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved: () => Promise<void>
}

export function CliVaultEditDialog({
  entry,
  readAt,
  open,
  onOpenChange,
  onSaved
}: CliVaultEditDialogProps): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const [name, setName] = useState(entry.name)
  const [accountLabel, setAccountLabel] = useState(entry.accountLabel)
  const [defaultArgsText, setDefaultArgsText] = useState(entry.defaultArgs.join(' '))
  const [accessMode, setAccessMode] = useState<CliVaultAccessMode>(entry.accessMode)
  const [scope, setScope] = useState<VaultScope>(entry.scope ?? GLOBAL_VAULT_SCOPE)
  const [unlimited, setUnlimited] = useState(entry.dailyLimit === null)
  const [dailyLimitText, setDailyLimitText] = useState(
    entry.dailyLimit === null ? '200' : String(entry.dailyLimit)
  )
  const [customForm, setCustomForm] = useState<CustomCliFormState>({
    binary: entry.customConfig?.binary ?? '',
    nativePath: entry.customConfig?.nativePath ?? '',
    configEnvVar: entry.customConfig?.configEnvVar ?? '',
    readonlyText: (entry.customConfig?.readonlySubcommands ?? []).join(', '),
    deniedText: (entry.customConfig?.deniedSubcommands ?? []).join(', ')
  })
  const [busy, setBusy] = useState<'save' | 'resync' | null>(null)

  const usedToday = apiKeyUsesToday(entry.usage, readAt)

  const handleSave = async (): Promise<void> => {
    if (scope.kind === 'folder' && !normalizeSecretPathScope(scope.pathScope)) {
      toast.error(
        t(
          'settings.cliVault.invalidFolderScope',
          'Enter a valid relative folder path for folder-scoped profiles.'
        )
      )
      return
    }
    const parsedLimit = unlimited ? null : Number.parseInt(dailyLimitText.trim(), 10)
    if (parsedLimit !== null && (!Number.isFinite(parsedLimit) || parsedLimit < 1)) {
      toast.error(
        t('settings.cliVault.invalidDailyLimit', 'Daily limit must be a positive number.')
      )
      return
    }
    setBusy('save')
    try {
      const res = await window.api.cliVault.update({
        id: entry.id,
        name: name.trim(),
        accountLabel: accountLabel.trim(),
        defaultArgs: defaultArgsText.trim().split(/\s+/).filter(Boolean),
        accessMode,
        dailyLimit: parsedLimit,
        scope,
        ...(entry.provider === 'custom' ? { customConfig: customFormToConfig(customForm) } : {})
      })
      if (!res.ok) {
        toast.error(
          'message' in res
            ? res.message
            : t('settings.cliVault.updateProfileFailed', 'Could not update CLI profile.')
        )
        setBusy(null)
        return
      }
      toast.success(
        t('settings.cliVault.updatedToast', 'Updated {{name}}.', { name: res.entry.name })
      )
      onOpenChange(false)
      await onSaved()
      setBusy(null)
    } catch (error) {
      setBusy(null)
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }

  const handleResync = async (): Promise<void> => {
    setBusy('resync')
    try {
      const res = await window.api.cliVault.resyncFromHost({ id: entry.id })
      if (!res.ok) {
        toast.error(
          'message' in res
            ? res.message
            : t('settings.cliVault.resyncFailed', 'Could not re-import credentials from home.')
        )
        setBusy(null)
        return
      }
      toast.success(
        t('settings.cliVault.resyncSuccess', 'Re-sealed {{count}} file(s) into {{name}}.', {
          count: res.entry.fileNames.length,
          name: res.entry.name
        })
      )
      await onSaved()
      setBusy(null)
    } catch (error) {
      setBusy(null)
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent surface="security" className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <span className="inline-flex items-center gap-2">
              <span>{t('settings.cliVault.editTitle', 'Edit CLI profile')}</span>
              <SettingsBadge tone="muted">
                {entry.provider === 'custom' && entry.customConfig?.binary
                  ? t('settings.cliVault.customBadge', 'custom · {{binary}}', {
                      binary: entry.customConfig.binary
                    })
                  : entry.provider}
              </SettingsBadge>
            </span>
          </DialogTitle>
        </DialogHeader>

        <div className="scrollbar-sleek max-h-[75vh] space-y-3 overflow-y-auto pr-1 text-sm">
          <div className="grid grid-cols-2 gap-2.5">
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">
                {t('settings.cliVault.profileNameLabel', 'Profile name')}
              </label>
              <Input
                value={name}
                disabled={busy !== null}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">
                {t('settings.cliVault.accountLabelEdit', 'Account label')}
              </label>
              <Input
                value={accountLabel}
                disabled={busy !== null}
                onChange={(e) => setAccountLabel(e.target.value)}
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">
              {t('settings.cliVault.defaultFlagsLabel', 'Default flags (optional)')}
            </label>
            <Input
              value={defaultArgsText}
              disabled={busy !== null}
              onChange={(e) => setDefaultArgsText(e.target.value)}
              placeholder={t(
                'settings.cliVault.defaultFlagsPlaceholder',
                '--profile Production --region us-east-1'
              )}
            />
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">
                {t('settings.cliVault.agentAccessLabel', 'Agent access')}
              </label>
              <Select
                value={accessMode}
                disabled={busy !== null}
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
                    {t('settings.cliVault.modeReadonlyShort', 'Read-only auto')}
                  </SelectItem>
                  <SelectItem value="ask">
                    {t('settings.cliVault.modeAskShort', 'Ask every time')}
                  </SelectItem>
                  <SelectItem value="never">
                    {t('settings.cliVault.modeNeverShort', 'Disabled')}
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">
                {t('settings.cliVault.dailyLimitLabel', 'Daily call limit')}
              </label>
              <div className="flex items-center gap-2">
                <Input
                  type="number"
                  min={1}
                  disabled={busy !== null || unlimited}
                  value={dailyLimitText}
                  onChange={(e) => setDailyLimitText(e.target.value)}
                />
                <label className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={unlimited}
                    disabled={busy !== null}
                    onChange={(e) => setUnlimited(e.target.checked)}
                  />
                  {t('settings.cliVault.unlimited', 'No limit')}
                </label>
              </div>
            </div>
          </div>

          <VaultScopeSelector value={scope} onChange={setScope} disabled={busy !== null} />

          {entry.provider === 'custom' ? (
            <CliVaultCustomFields
              value={customForm}
              onChange={setCustomForm}
              disabled={busy !== null}
            />
          ) : null}

          <div className="space-y-2 rounded-md border border-border/60 bg-card/40 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium">
                <FileLock2 className="size-3.5 text-muted-foreground" />
                {t('settings.cliVault.sealedFilesTitle', 'Sealed files ({{count}})', {
                  count: entry.fileNames.length
                })}
              </span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busy !== null}
                onClick={() => void handleResync()}
              >
                {busy === 'resync' ? (
                  <Loader2 className="size-3 animate-spin" />
                ) : (
                  <RefreshCw className="size-3" />
                )}
                {t('settings.cliVault.resyncFromHome', 'Re-sync from home')}
              </Button>
            </div>
            <ul className="scrollbar-sleek max-h-28 space-y-0.5 overflow-y-auto font-mono text-2xs text-muted-foreground">
              {entry.fileNames.map((fileName) => (
                <li key={fileName} className="truncate">
                  {fileName}
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap gap-x-3 gap-y-0.5 pt-1 text-2xs text-muted-foreground">
              <span>
                {t('settings.cliVault.detailUsedToday', 'Today: {{count}}', { count: usedToday })}
              </span>
              <span>
                {t('settings.cliVault.detailUpdatedAt', 'Updated: {{when}}', {
                  when: new Date(entry.updatedAt).toLocaleString(locale)
                })}
              </span>
              {entry.lastUsedAt ? (
                <span>
                  {t('settings.cliVault.detailLastUsedAt', 'Last used: {{when}}', {
                    when: new Date(entry.lastUsedAt).toLocaleString(locale)
                  })}
                </span>
              ) : null}
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <Button variant="ghost" disabled={busy !== null} onClick={() => onOpenChange(false)}>
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button disabled={busy !== null || !name.trim()} onClick={() => void handleSave()}>
              {busy === 'save' ? <Loader2 className="size-3.5 animate-spin" /> : null}
              {t('common.save', 'Save')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
