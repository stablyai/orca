import React from 'react'
import { Loader2 } from 'lucide-react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { GlobalRulesTargetState } from '../../../../../shared/global-rules/global-rules-types'

function statusBadge(
  target: GlobalRulesTargetState,
  t: Translate
): {
  label: string
  variant: 'compactOutline' | 'compactMuted' | 'warning' | 'destructive'
} {
  switch (target.status) {
    case 'linked':
      return {
        label: t('settings.globalRules.status.linked', 'Synced'),
        variant: 'compactOutline'
      }
    case 'copied':
      return {
        label: t('settings.globalRules.status.copied', 'Synced copy'),
        variant: 'compactOutline'
      }
    case 'stale-copy':
      return {
        label: t('settings.globalRules.status.staleCopy', 'Out of sync'),
        variant: 'warning'
      }
    case 'conflict':
      return {
        label: t('settings.globalRules.status.conflict', 'Existing file'),
        variant: 'warning'
      }
    case 'error':
      return {
        label: t('settings.globalRules.status.error', 'Error'),
        variant: 'destructive'
      }
    case 'unlinked':
      return {
        label: t('settings.globalRules.status.unlinked', 'Not linked'),
        variant: 'compactMuted'
      }
  }
}

export function GlobalRulesTargetRow({
  row,
  disabled,
  busy,
  onLink,
  onUnlink,
  onResolveConflict
}: {
  row: GlobalRulesTargetState
  disabled: boolean
  busy: boolean
  onLink: (row: GlobalRulesTargetState) => void
  onUnlink: (row: GlobalRulesTargetState) => void
  onResolveConflict: (row: GlobalRulesTargetState) => void
}): React.JSX.Element {
  const t = useTranslate()
  const badge = statusBadge(row, t)
  const isSynced = row.status === 'linked' || row.status === 'copied' || row.status === 'stale-copy'

  return (
    <div
      data-settings-row=""
      data-global-rules-target={row.id}
      className="flex items-center justify-between gap-4 py-3"
    >
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border bg-background">
          <AgentIcon agent={row.iconAgent} className="size-4" />
        </div>
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-foreground">{row.displayName}</span>
            <Badge variant={badge.variant}>{badge.label}</Badge>
          </div>
          <div className="truncate font-mono text-xs text-muted-foreground">{row.displayPath}</div>
          {row.error ? <p className="text-2xs text-destructive">{row.error}</p> : null}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {row.status === 'conflict' ? (
          <Button
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={() => onResolveConflict(row)}
          >
            {t('settings.globalRules.resolveConflict', 'Resolve…')}
          </Button>
        ) : row.status === 'stale-copy' ? (
          <>
            <Button variant="outline" size="sm" disabled={disabled} onClick={() => onLink(row)}>
              {busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
              {t('settings.globalRules.refreshCopy', 'Refresh')}
            </Button>
            <Switch
              checked
              disabled={disabled}
              aria-label={t('settings.globalRules.toggleAgent', 'Sync {{agent}}', {
                agent: row.displayName
              })}
              onCheckedChange={(checked) => {
                if (!checked) {
                  onUnlink(row)
                }
              }}
            />
          </>
        ) : row.status === 'error' ? null : (
          <Switch
            checked={isSynced}
            disabled={disabled || row.linkMode === 'canonical'}
            aria-label={t('settings.globalRules.toggleAgent', 'Sync {{agent}}', {
              agent: row.displayName
            })}
            onCheckedChange={(checked) => {
              if (checked) {
                onLink(row)
              } else {
                onUnlink(row)
              }
            }}
          />
        )}
      </div>
    </div>
  )
}
