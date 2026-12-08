import { useCallback, useEffect, useState } from 'react'
import { History, Pencil, Shield, ShieldAlert, ShieldCheck, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { AgentSecretSandboxStatus } from '../../../../../shared/agent-secrets/agent-secret-sandbox'
import {
  isCliVaultAccessMode,
  type CliVaultAccessMode,
  type CliVaultAuditRecord,
  type CliVaultEntry
} from '../../../../../shared/cli-vault/cli-vault-types'
import { apiKeyUsesToday } from '../../../../../shared/api-keys/api-key-use-limits'
import { SettingsBadge } from '../form-controls/SettingsFormControls'
import { CliVaultAddDialog } from './CliVaultAddDialog'
import { CliVaultEditDialog } from './CliVaultEditDialog'
import { VaultScopedGroupList } from '../secrets-vault/VaultScopedGroupList'

type Listing =
  | { ok: true; entries: CliVaultEntry[]; readAt: number }
  | { ok: false; message: string }

export function CliVaultPane({
  hideShieldCard = false
}: {
  hideShieldCard?: boolean
} = {}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const confirm = useConfirmationDialog()
  const [listing, setListing] = useState<Listing | null>(null)
  const [shield, setShield] = useState<AgentSecretSandboxStatus | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [editEntry, setEditEntry] = useState<CliVaultEntry | null>(null)
  const [auditEntry, setAuditEntry] = useState<CliVaultEntry | null>(null)
  const [auditRecords, setAuditRecords] = useState<CliVaultAuditRecord[] | null>(null)

  const reload = useCallback(async () => {
    const [listRes, shieldRes] = await Promise.all([
      window.api.cliVault.list(),
      window.api.cliVault.getShieldStatus()
    ])
    setListing(
      listRes.ok
        ? { ok: true, entries: listRes.value, readAt: Date.now() }
        : { ok: false, message: 'message' in listRes ? listRes.message : '' }
    )
    setShield(shieldRes)
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  const changeAccessMode = async (
    entry: CliVaultEntry,
    nextMode: CliVaultAccessMode
  ): Promise<void> => {
    const res = await window.api.cliVault.update({
      id: entry.id,
      name: entry.name,
      accountLabel: entry.accountLabel,
      defaultArgs: entry.defaultArgs,
      accessMode: nextMode,
      dailyLimit: entry.dailyLimit
    })
    if (!res.ok) {
      toast.error(
        'message' in res
          ? res.message
          : t('settings.cliVault.updateFailed', 'Could not update access rule.')
      )
      return
    }
    await reload()
  }

  const removeEntry = async (entry: CliVaultEntry): Promise<void> => {
    const ok = await confirm({
      title: t('settings.cliVault.deleteTitle', 'Delete {{name}}?', { name: entry.name }),
      description: t(
        'settings.cliVault.deleteDescription',
        'Removes the sealed CLI credentials from Orca. Agents will no longer be able to invoke this profile.'
      ),
      confirmLabel: t('settings.cliVault.deleteConfirm', 'Delete'),
      confirmVariant: 'destructive'
    })
    if (!ok) {
      return
    }
    const res = await window.api.cliVault.delete({ id: entry.id })
    if (!res.ok) {
      toast.error(t('settings.cliVault.deleteFailed', 'Could not delete CLI profile.'))
      return
    }
    await reload()
  }

  const openAudit = async (entry: CliVaultEntry): Promise<void> => {
    setAuditEntry(entry)
    setAuditRecords(null)
    const records = await window.api.cliVault.listAudit({ entryId: entry.id })
    setAuditRecords(records ?? [])
  }

  return (
    <div className="space-y-4">
      {!hideShieldCard ? (
        <div className="rounded-md border border-border/60 bg-card/50 px-3 py-2.5">
          <div className="flex min-w-0 items-start gap-2">
            {shield?.available ? (
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-status-success" />
            ) : (
              <ShieldAlert className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            )}
            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium">
                  {t('settings.cliVault.shieldTitle', 'Agent secret shield')}
                </span>
                <SettingsBadge tone="muted">
                  {shield === null
                    ? t('settings.cliVault.checking', 'Checking')
                    : shield.available
                      ? shield.backend
                      : t('settings.cliVault.unavailableBadge', 'Unavailable')}
                </SettingsBadge>
              </div>
              <p className="text-xs text-muted-foreground">
                {shield?.detail ??
                  t(
                    'settings.cliVault.shieldLoading',
                    'Checking OS sandbox capability for hiding credential files from agent shells.'
                  )}
              </p>
              <p className="font-mono text-2xs text-muted-foreground">
                {t('settings.cliVault.sandboxCommandHint', 'orca sandbox run -- <agent-command>')}
              </p>
            </div>
          </div>
        </div>
      ) : null}

      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          {t(
            'settings.cliVault.intro',
            'Agents invoke `orca cli list` and `orca cli run --profile NAME -- <args>` while credentials stay sealed in Orca and tokens are scrubbed from output.'
          )}
        </p>
        <Button size="sm" variant="outline" onClick={() => setImportOpen(true)}>
          <Shield className="size-3.5" />
          {t('settings.cliVault.addProfile', 'Add CLI profile')}
        </Button>
      </div>

      {listing === null ? null : !listing.ok ? (
        <p className="text-xs text-destructive">
          {listing.message ||
            t('settings.cliVault.unavailable', 'The CLI vault could not be read.')}
        </p>
      ) : listing.entries.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'settings.cliVault.empty',
            'No vaulted CLI profiles yet. Import an existing login from your home folder or sign in directly into the vault.'
          )}
        </p>
      ) : (
        <VaultScopedGroupList
          items={listing.entries}
          renderItem={(entry) => {
            const used = apiKeyUsesToday(entry.usage, listing.readAt)
            const usageSummary =
              entry.dailyLimit === null
                ? t('settings.cliVault.usedNoLimit', '{{files}} sealed file(s) · {{count}} today', {
                    files: entry.fileNames.length,
                    count: used
                  })
                : t(
                    'settings.cliVault.usedOfLimit',
                    '{{files}} sealed file(s) · {{count}} of {{limit}} today',
                    { files: entry.fileNames.length, count: used, limit: entry.dailyLimit }
                  )
            const lastUsedSuffix = entry.lastUsedAt
              ? ` · ${t('settings.cliVault.lastUsed', 'used {{when}}', {
                  when: formatUiRelativeTime(entry.lastUsedAt - listing.readAt)
                })}`
              : ''
            return (
              <li key={entry.id} className="flex items-start gap-3 px-3 py-2.5">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className="font-mono text-sm text-foreground underline-offset-2 hover:underline"
                      onClick={() => setEditEntry(entry)}
                    >
                      {entry.name}
                    </button>
                    <SettingsBadge tone="muted">
                      {entry.provider === 'custom' && entry.customConfig?.binary
                        ? t('settings.cliVault.customBadge', 'custom · {{binary}}', {
                            binary: entry.customConfig.binary
                          })
                        : entry.provider}
                    </SettingsBadge>
                    <span className="truncate text-xs text-muted-foreground">
                      {entry.accountLabel}
                    </span>
                  </div>
                  <div className="text-2xs text-muted-foreground">
                    {usageSummary}
                    {lastUsedSuffix}
                    {entry.defaultArgs.length > 0 ? ` · ${entry.defaultArgs.join(' ')}` : ''}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Select
                    value={entry.accessMode}
                    onValueChange={(value) => {
                      if (isCliVaultAccessMode(value)) {
                        void changeAccessMode(entry, value)
                      }
                    }}
                  >
                    <SelectTrigger className="h-7 w-40">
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
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t('settings.cliVault.edit', 'Edit profile')}
                    onClick={() => setEditEntry(entry)}
                  >
                    <Pencil />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t('settings.cliVault.audit', 'Audit history')}
                    onClick={() => void openAudit(entry)}
                  >
                    <History />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t('settings.cliVault.delete', 'Delete profile')}
                    onClick={() => void removeEntry(entry)}
                  >
                    <Trash2 />
                  </Button>
                </div>
              </li>
            )
          }}
        />
      )}

      <CliVaultAddDialog open={importOpen} onOpenChange={setImportOpen} onSaved={reload} />

      {editEntry ? (
        <CliVaultEditDialog
          key={`${editEntry.id}:${editEntry.updatedAt}`}
          entry={editEntry}
          readAt={listing?.ok ? listing.readAt : editEntry.updatedAt}
          open
          onOpenChange={(next) => {
            if (!next) {
              setEditEntry(null)
            }
          }}
          onSaved={reload}
        />
      ) : null}

      <Dialog open={auditEntry !== null} onOpenChange={(open) => !open && setAuditEntry(null)}>
        <DialogContent surface="security" className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {auditEntry
                ? t('settings.cliVault.auditTitleFor', 'Sealed audit log · {{name}}', {
                    name: auditEntry.name
                  })
                : t('settings.cliVault.auditTitle', 'Sealed audit log')}
            </DialogTitle>
          </DialogHeader>
          {auditRecords === null ? (
            <p className="text-xs text-muted-foreground">
              {t('settings.cliVault.auditLoading', 'Reading sealed records…')}
            </p>
          ) : auditRecords.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t('settings.cliVault.auditEmpty', 'No recorded uses yet.')}
            </p>
          ) : (
            <ul className="scrollbar-sleek max-h-72 divide-y divide-border/60 overflow-y-auto rounded-md border border-border/60 text-xs">
              {auditRecords.map((rec) => (
                <li
                  key={rec.useId ?? `${rec.at}-${rec.action}-${rec.result}`}
                  className="space-y-0.5 px-3 py-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono">{rec.commandSummary ?? rec.action}</span>
                    <SettingsBadge tone="muted">{rec.result}</SettingsBadge>
                  </div>
                  <div className="text-2xs text-muted-foreground">
                    {t('settings.cliVault.auditMeta', '{{when}} · approval: {{approval}}', {
                      when: new Date(rec.at).toLocaleString(locale),
                      approval: rec.approval
                    })}
                    {rec.classification ? ` · ${rec.classification}` : ''}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
