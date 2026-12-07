import { useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, Shield, ShieldCheck, Trash2, Variable } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsBadge } from '../form-controls/SettingsFormControls'
import { ConfirmDeleteAllSecretsDialog } from './ConfirmDeleteAllSecretsDialog'

export type SecretScopeRow =
  | {
      id: string
      kind: 'secret'
      name: string
      sealed: boolean
      hasBinding: boolean
    }
  | {
      id: string
      kind: 'env'
      name: string
      value: string
    }

export type SecretsBulkAction = 'shield' | 'allow-agent' | 'delete'

type SecretsScopeGroupCardProps = {
  icon: React.ReactNode
  title: string
  subtitle?: string
  rows: readonly SecretScopeRow[]
  filterQuery: string
  defaultExpanded?: boolean
  onToggleRowShield: (row: SecretScopeRow) => Promise<void>
  onDeleteRow: (row: SecretScopeRow) => Promise<void>
  onBulkAction: (
    action: SecretsBulkAction,
    selectedRows: readonly SecretScopeRow[]
  ) => Promise<void>
  onDeleteAll: () => Promise<void>
}

export function SecretsScopeGroupCard({
  icon,
  title,
  subtitle,
  rows,
  filterQuery,
  defaultExpanded = false,
  onToggleRowShield,
  onDeleteRow,
  onBulkAction,
  onDeleteAll
}: SecretsScopeGroupCardProps): React.JSX.Element {
  const t = useTranslate()
  const [expanded, setExpanded] = useState(defaultExpanded)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [deleteAllOpen, setDeleteAllOpen] = useState(false)
  const [busy, setBusy] = useState(false)

  const normalizedQuery = filterQuery.trim().toLowerCase()
  const visibleRows = useMemo(
    () =>
      normalizedQuery ? rows.filter((r) => r.name.toLowerCase().includes(normalizedQuery)) : rows,
    [rows, normalizedQuery]
  )

  const isOpen = expanded || Boolean(normalizedQuery && visibleRows.length > 0)
  const secretCount = rows.filter((r) => r.kind === 'secret').length
  const envCount = rows.filter((r) => r.kind === 'env').length

  const activeSelected = useMemo(
    () => visibleRows.filter((r) => selectedIds.has(r.id)),
    [visibleRows, selectedIds]
  )

  const toggleSelect = (id: string): void => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) {
        next.delete(id)
      } else {
        next.add(id)
      }
      return next
    })
  }

  const selectMatching = (predicate: (row: SecretScopeRow) => boolean): void => {
    setSelectedIds(new Set(visibleRows.filter(predicate).map((r) => r.id)))
  }

  const runBulk = async (action: SecretsBulkAction): Promise<void> => {
    if (activeSelected.length === 0 || busy) {
      return
    }
    setBusy(true)
    try {
      await onBulkAction(action, activeSelected)
      setSelectedIds(new Set())
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="rounded-md border border-border/60 bg-card/40">
      <div className="flex items-center justify-between gap-2 px-3 py-2">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
          onClick={() => setExpanded((prev) => !prev)}
        >
          {isOpen ? (
            <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="shrink-0 text-muted-foreground">{icon}</span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="truncate text-sm font-medium">{title}</span>
              <SettingsBadge tone="muted">
                {t('settings.secretsVault.groupCounts', '{{secrets}} sealed · {{env}} plain', {
                  secrets: secretCount,
                  env: envCount
                })}
              </SettingsBadge>
            </div>
            {subtitle ? (
              <p className="truncate text-2xs text-muted-foreground">{subtitle}</p>
            ) : null}
          </div>
        </button>
        {rows.length > 0 ? (
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-xs text-destructive hover:text-destructive"
            onClick={() => setDeleteAllOpen(true)}
          >
            <Trash2 className="size-3.5" />
            {t('settings.secretsVault.deleteAllButton', 'Delete all')}
          </Button>
        ) : null}
      </div>

      {isOpen ? (
        <div className="border-t border-border/50">
          {visibleRows.length === 0 ? (
            <p className="px-3 py-2.5 text-xs text-muted-foreground">
              {rows.length === 0
                ? t('settings.secretsVault.groupEmpty', 'No secrets or env vars in this scope.')
                : t('settings.secretsVault.noMatches', 'No keys match your filter.')}
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/40 bg-muted/25 px-3 py-1.5 text-2xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-muted-foreground">
                    {t('settings.secretsVault.selectLabel', 'Select:')}
                  </span>
                  <button
                    type="button"
                    className="rounded px-1.5 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                    onClick={() => selectMatching(() => true)}
                  >
                    {t('settings.secretsVault.selectAll', 'All')}
                  </button>
                  <button
                    type="button"
                    className="rounded px-1.5 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                    onClick={() => selectMatching((r) => r.kind === 'secret')}
                  >
                    {t('settings.secretsVault.selectSealed', 'Sealed')}
                  </button>
                  <button
                    type="button"
                    className="rounded px-1.5 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                    onClick={() => selectMatching((r) => r.kind === 'env')}
                  >
                    {t('settings.secretsVault.selectPlain', 'Plain')}
                  </button>
                  {activeSelected.length > 0 ? (
                    <button
                      type="button"
                      className="rounded px-1.5 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                      onClick={() => setSelectedIds(new Set())}
                    >
                      {t('settings.secretsVault.clearSelection', 'Clear ({{count}})', {
                        count: activeSelected.length
                      })}
                    </button>
                  ) : null}
                </div>
                {activeSelected.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-6 px-2 text-2xs"
                      disabled={busy}
                      onClick={() => void runBulk('shield')}
                    >
                      <ShieldCheck className="size-3" />
                      {t('settings.secretsVault.bulkShield', 'Shield ({{count}})', {
                        count: activeSelected.length
                      })}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-6 px-2 text-2xs"
                      disabled={busy}
                      onClick={() => void runBulk('allow-agent')}
                    >
                      <Shield className="size-3" />
                      {t('settings.secretsVault.bulkAllowAgent', 'Allow in agent env')}
                    </Button>
                    <Button
                      size="sm"
                      variant="destructive"
                      className="h-6 px-2 text-2xs"
                      disabled={busy}
                      onClick={() => void runBulk('delete')}
                    >
                      <Trash2 className="size-3" />
                      {t('settings.secretsVault.bulkDelete', 'Delete ({{count}})', {
                        count: activeSelected.length
                      })}
                    </Button>
                  </div>
                ) : null}
              </div>

              <ul className="scrollbar-sleek max-h-80 divide-y divide-border/50 overflow-y-auto">
                {visibleRows.map((row) => (
                  <li key={row.id} className="flex items-center justify-between gap-2 px-3 py-1.5">
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(row.id)}
                        onChange={() => toggleSelect(row.id)}
                        aria-label={row.name}
                      />
                      {row.kind === 'secret' ? (
                        <ShieldCheck className="size-3.5 shrink-0 text-status-success" />
                      ) : (
                        <Variable className="size-3.5 shrink-0 text-muted-foreground" />
                      )}
                      <span className="truncate font-mono text-xs">{row.name}</span>
                      {row.kind === 'secret' ? (
                        <>
                          <SettingsBadge tone="muted">
                            {row.sealed
                              ? t('settings.cliVault.globalShielded', 'Shielded from agents')
                              : t('settings.cliVault.globalDirect', 'Agent-visible')}
                          </SettingsBadge>
                          {!row.hasBinding ? (
                            <SettingsBadge tone="muted">
                              {t('settings.cliVault.globalUnset', 'Not set')}
                            </SettingsBadge>
                          ) : null}
                        </>
                      ) : (
                        <SettingsBadge tone="muted">
                          {t('settings.cliVault.globalEnvBadge', 'Plain env')}
                        </SettingsBadge>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-6 px-2 text-2xs"
                        onClick={() => void onToggleRowShield(row)}
                      >
                        {row.kind === 'secret' && row.sealed
                          ? t('settings.cliVault.unshieldAction', 'Allow in agent env')
                          : t('settings.cliVault.shieldAction', 'Shield')}
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={t('settings.cliVault.deleteGlobalSecret', 'Remove {{name}}', {
                          name: row.name
                        })}
                        onClick={() => void onDeleteRow(row)}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      ) : null}

      <ConfirmDeleteAllSecretsDialog
        open={deleteAllOpen}
        scopeLabel={title}
        secretCount={secretCount}
        envCount={envCount}
        onOpenChange={setDeleteAllOpen}
        onConfirm={async () => {
          await onDeleteAll()
          setSelectedIds(new Set())
        }}
      />
    </div>
  )
}
