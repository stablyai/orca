import { useCallback, useEffect, useRef, useState } from 'react'
import { Copy, Eye, EyeOff, Pencil, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
import { useTranslate } from '@/i18n/use-translate'
import type { ApiKeyEntry } from '../../../../../shared/api-keys/api-keys-types'
import { apiKeyUsesToday } from '../../../../../shared/api-keys/api-key-use-limits'
import { ApiKeyDialog } from './ApiKeyDialog'
import { GlobalSecretsSection } from '../cli-vault/GlobalSecretsSection'
import { VaultScopedGroupList } from '../secrets-vault/VaultScopedGroupList'

// `readAt` dates the list, so "used 3 minutes ago" reads the same on every render until it reloads.
type Listing = { ok: true; entries: ApiKeyEntry[]; readAt: number } | { ok: false; message: string }

/**
 * Settings > API keys: keys agents may use through Orca without seeing them. Showing or copying a
 * key asks for Touch ID or the account password first, as a saved password does.
 */
export function ApiKeysPane({
  hideGlobalSecrets = false
}: {
  hideGlobalSecrets?: boolean
} = {}): React.JSX.Element {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const [listing, setListing] = useState<Listing | null>(null)
  // Each opening is numbered: a save still running from a closed form must not close a newer one.
  const [editing, setEditing] = useState<{ entry: ApiKeyEntry | null; opening: number } | null>(
    null
  )
  const openings = useRef(0)
  const openEditor = (entry: ApiKeyEntry | null): void =>
    setEditing({ entry, opening: ++openings.current })
  const [shown, setShown] = useState<{ id: string; value: string } | null>(null)
  // Each reveal and each hide is numbered: a reveal that ends after a later one, or after the key
  // was hidden, must not show the key again.
  const shownTurn = useRef(0)
  const hideKey = (): void => {
    shownTurn.current += 1
    setShown(null)
  }

  const reload = useCallback(async () => {
    const result = await window.api.apiKeys.list()
    setListing(
      result.ok
        ? { ok: true, entries: result.value, readAt: Date.now() }
        : { ok: false, message: 'message' in result ? result.message : '' }
    )
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  const authText = (reason: 'auth-failed' | 'not-found' | 'unavailable'): string =>
    reason === 'auth-failed'
      ? t('settings.apiKeys.authFailed', 'Orca could not confirm it is you.')
      : reason === 'not-found'
        ? t('settings.apiKeys.notFound', 'This key was deleted.')
        : t('settings.apiKeys.unavailable', 'The key could not be read.')

  const reveal = async (entry: ApiKeyEntry): Promise<void> => {
    if (shown?.id === entry.id) {
      hideKey()
      return
    }
    const turn = ++shownTurn.current
    const result = await window.api.apiKeys.reveal({ id: entry.id })
    if (turn !== shownTurn.current) {
      return
    }
    if (result.ok) {
      setShown({ id: entry.id, value: result.value })
    } else {
      toast.error(authText(result.reason))
    }
  }

  const copy = async (entry: ApiKeyEntry): Promise<void> => {
    const result = await window.api.apiKeys.copy({ id: entry.id })
    if (result.ok) {
      toast.success(t('settings.apiKeys.copied', 'Copied. The clipboard clears in two minutes.'))
    } else {
      toast.error(authText(result.reason))
    }
  }

  const remove = async (entry: ApiKeyEntry): Promise<void> => {
    const confirmed = await confirm({
      title: t('settings.apiKeys.deleteTitle', 'Delete {{name}}?', {
        name: entry.name
      }),
      description: t(
        'settings.apiKeys.deleteDescription',
        'Agents can no longer use it. This can’t be undone.'
      ),
      confirmLabel: t('settings.apiKeys.deleteConfirm', 'Delete'),
      confirmVariant: 'destructive'
    })
    if (!confirmed) {
      return
    }
    const result = await window.api.apiKeys.delete({ id: entry.id })
    if (!result.ok) {
      toast.error(t('settings.apiKeys.deleteFailed', 'Could not delete the key.'))
    }
    hideKey()
    await reload()
  }

  const accessText = (entry: ApiKeyEntry): string => {
    switch (entry.agentAccess?.mode ?? 'ask') {
      case 'never':
        return t('settings.apiKeys.accessNever', 'Agents: never')
      case 'allow':
        return t('settings.apiKeys.accessAllow', 'Agents: listed bots without asking')
      case 'ask':
        return t('settings.apiKeys.accessAsk', 'Agents: ask every time')
    }
  }

  const todayText = (entry: ApiKeyEntry, readAt: number): string => {
    const count = apiKeyUsesToday(entry.usage, readAt)
    return entry.dailyLimit === null
      ? t('settings.apiKeys.usedTodayNoLimit', '{{count}} today, no limit', { count })
      : t('settings.apiKeys.usedTodayOfLimit', '{{count}} of {{limit}} today', {
          count,
          limit: entry.dailyLimit
        })
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-xs text-muted-foreground">
          {t(
            'settings.apiKeys.intro',
            'Agents run `orca keys list` and `orca http --key NAME` instead of asking you for a key.'
          )}
        </p>
        <Button size="sm" variant="outline" onClick={() => openEditor(null)}>
          <Plus />
          {t('settings.apiKeys.add', 'Add key')}
        </Button>
      </div>
      {listing === null ? null : !listing.ok ? (
        <p className="text-xs text-destructive">
          {listing.message || t('settings.apiKeys.unavailable', 'The key could not be read.')}
        </p>
      ) : listing.entries.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t('settings.apiKeys.empty', 'No API keys yet.')}
        </p>
      ) : (
        <VaultScopedGroupList
          items={listing.entries}
          renderItem={(entry) => (
            <li key={entry.id} className="flex items-start gap-3 px-3 py-2">
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-mono text-sm">{entry.name}</span>
                  <span className="text-xs text-muted-foreground">{entry.service}</span>
                </div>
                <div className="text-2xs text-muted-foreground">
                  {entry.allowedHosts.join(', ')} ·{' '}
                  {entry.attach.kind === 'header'
                    ? t('settings.apiKeys.viaHeader', 'header {{name}}', {
                        name: entry.attach.header
                      })
                    : t('settings.apiKeys.viaQuery', 'query {{name}}', {
                        name: entry.attach.param
                      })}
                  {entry.envAllowed
                    ? ` · ${t('settings.apiKeys.envOn', 'env {{name}}', { name: entry.envName ?? entry.name })}`
                    : ''}
                  {` · ${accessText(entry)}`}
                  {` · ${entry.allowedMethods.join(', ')}`}
                  {` · ${todayText(entry, listing.readAt)}`}
                  {entry.lastUsedAt
                    ? ` · ${t('settings.apiKeys.lastUsed', 'used {{when}}', {
                        when: formatUiRelativeTime(entry.lastUsedAt - listing.readAt)
                      })}`
                    : ''}
                </div>
                {shown?.id === entry.id ? (
                  <div className="break-all font-mono text-xs">{shown.value}</div>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={
                    shown?.id === entry.id
                      ? t('settings.apiKeys.hide', 'Hide key')
                      : t('settings.apiKeys.show', 'Show key')
                  }
                  onClick={() => void reveal(entry)}
                >
                  {shown?.id === entry.id ? <EyeOff /> : <Eye />}
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={t('settings.apiKeys.copy', 'Copy key')}
                  onClick={() => void copy(entry)}
                >
                  <Copy />
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={t('settings.apiKeys.edit', 'Edit key')}
                  onClick={() => openEditor(entry)}
                >
                  <Pencil />
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={t('settings.apiKeys.delete', 'Delete key')}
                  onClick={() => void remove(entry)}
                >
                  <Trash2 />
                </Button>
              </div>
            </li>
          )}
        />
      )}
      {!hideGlobalSecrets ? <GlobalSecretsSection /> : null}
      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent surface="security" className="sm:max-w-lg">
          {editing !== null ? (
            <ApiKeyDialog
              key={editing.opening}
              entry={editing.entry}
              onDone={(saved) => {
                const opening = editing.opening
                setEditing((now) => (now?.opening === opening ? null : now))
                if (saved) {
                  hideKey()
                  void reload()
                }
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  )
}
