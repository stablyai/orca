import { useState } from 'react'
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  type DragEndEvent,
  useSensor,
  useSensors
} from '@dnd-kit/core'
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { GripVertical, Loader2, Plus, RefreshCw, ShieldCheck } from 'lucide-react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '../../../../store/index'
import { Badge } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import type { CursorAccountPoolAccount } from '../../../../../../shared/cursor-accounts/cursor-account-pool-state'
import type { CursorAccountPoolModel } from './use-cursor-account-pool'

function resetWhen(ms: number | null, locale: string): string | null {
  if (ms === null) {
    return null
  }
  return new Date(ms).toLocaleDateString(locale, { month: 'short', day: 'numeric' })
}

async function runAccountAction(
  key: string,
  work: () => Promise<void>,
  setBusy: (value: string | null) => void,
  refreshRateLimits: () => Promise<void>
): Promise<void> {
  setBusy(key)
  try {
    await work()
    await refreshRateLimits()
  } finally {
    setBusy(null)
  }
}

function AccountRow({
  account,
  busy,
  onLogout,
  onRemove,
  onRefresh
}: {
  account: CursorAccountPoolAccount
  busy: boolean
  onLogout: () => void
  onRemove: () => void
  onRefresh: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition } =
    useSortable({
      id: account.id,
      disabled: busy
    })
  const when = resetWhen(account.usage?.resetsAtMs ?? null, locale)
  const name =
    account.email ??
    account.displayName ??
    t('auto.components.settings.CursorAccountsSection.signedIn', 'Signed in')
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className="flex items-start gap-3 border-b border-border py-3 last:border-b-0"
    >
      <button
        type="button"
        ref={setActivatorNodeRef}
        className="mt-0.5 inline-flex size-4 shrink-0 cursor-grab items-center justify-center text-muted-foreground disabled:cursor-not-allowed"
        disabled={busy}
        {...attributes}
        {...(busy ? {} : listeners)}
        aria-label={t(
          'auto.components.settings.CursorAccountsSection.dragLabel',
          'Drag to reorder'
        )}
      >
        <GripVertical className="size-3.5" />
      </button>
      <ShieldCheck
        className={cn(
          'mt-0.5 size-4 shrink-0',
          account.hasSession ? 'text-foreground' : 'text-muted-foreground'
        )}
      />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="truncate text-xs font-medium">{name}</p>
        <p className="text-xs text-muted-foreground">
          {account.consuming && account.hasSession
            ? t(
                'auto.components.settings.CursorAccountsSection.spending',
                'In use for new Cursor calls.'
              )
            : account.hasSession
              ? t(
                  'auto.components.settings.CursorAccountsSection.saved',
                  'Saved for when the accounts above run out.'
                )
              : t(
                  'auto.components.settings.CursorAccountsSection.loggedOut',
                  'Signed out. This card stays until you remove it.'
                )}
        </p>
        {account.usage &&
        (account.usage.buckets.length > 0 || account.usage.monthlyPercent !== null) ? (
          <div className="space-y-1 pt-1">
            {account.usage.buckets.map((bucket) => (
              <div key={bucket.name} className="flex items-center gap-2 text-xs">
                <Badge variant="secondary">
                  <span className="tabular-nums">{Math.round(bucket.usedPercent)}%</span>
                </Badge>
                <span className="text-muted-foreground">{bucket.name}</span>
              </div>
            ))}
            {account.usage.monthlyPercent !== null ? (
              <div className="flex items-center gap-2 text-xs">
                <Badge variant="secondary">
                  <span className="tabular-nums">{Math.round(account.usage.monthlyPercent)}%</span>
                </Badge>
                <span className="text-muted-foreground">
                  {t('auto.components.settings.CursorAccountsSection.planTotal', 'Plan')}
                </span>
              </div>
            ) : null}
            {when ? (
              <p className="text-xs text-muted-foreground">
                {t('auto.components.settings.CursorAccountsSection.resets', 'Resets {{when}}', {
                  when
                })}
              </p>
            ) : null}
          </div>
        ) : null}
        {account.usage?.error ? (
          <p className="text-xs text-destructive">{account.usage.error}</p>
        ) : null}
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        <Button variant="outline" size="xs" disabled={busy} onClick={onRefresh}>
          <RefreshCw className="size-3" />
          {t('auto.components.settings.CursorAccountsSection.refreshUsage', 'Refresh usage')}
        </Button>
        {account.consuming && account.hasSession ? (
          <Button variant="outline" size="xs" disabled={busy} onClick={onLogout}>
            {t('auto.components.settings.CursorAccountsSection.logOut', 'Log out')}
          </Button>
        ) : (
          <Button variant="outline" size="xs" disabled={busy} onClick={onRemove}>
            {t('auto.components.settings.CursorAccountsSection.remove', 'Remove')}
          </Button>
        )}
      </div>
    </div>
  )
}

export function CursorAccountPoolCard({
  pool
}: {
  pool: CursorAccountPoolModel
}): React.JSX.Element {
  const t = useTranslate()
  const refreshRateLimits = useAppStore((s) => s.refreshRateLimits)
  const [busy, setBusy] = useState<string | null>(null)
  const accounts = pool.state?.accounts ?? []
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  )

  const onDragEnd = (event: DragEndEvent): void => {
    if (busy !== null) {
      return
    }
    const { active, over } = event
    if (!over || active.id === over.id) {
      return
    }
    const ids = accounts.map((account) => account.id)
    const from = ids.indexOf(String(active.id))
    const to = ids.indexOf(String(over.id))
    if (from === -1 || to === -1) {
      return
    }
    void runAccountAction(
      'reorder',
      () => pool.reorder(arrayMove(ids, from, to)),
      setBusy,
      refreshRateLimits
    )
  }

  return (
    <div className="py-1">
      {pool.state?.sharedPool ? (
        <p className="pb-2 text-xs text-muted-foreground">
          {t(
            'auto.components.settings.CursorAccountsSection.sharedPool',
            'A shared-pool sign-in stays in use. Orca still skips a personal sign-in whose included allowance is gone.'
          )}
        </p>
      ) : null}
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext
          items={accounts.map((account) => account.id)}
          strategy={verticalListSortingStrategy}
        >
          {accounts.map((account) => (
            <AccountRow
              key={account.id}
              account={account}
              busy={busy !== null}
              onLogout={() =>
                void runAccountAction(
                  account.id,
                  () => pool.logout(account.id),
                  setBusy,
                  refreshRateLimits
                )
              }
              onRemove={() =>
                void runAccountAction(
                  account.id,
                  () => pool.remove(account.id),
                  setBusy,
                  refreshRateLimits
                )
              }
              onRefresh={() =>
                void runAccountAction(
                  account.id,
                  () => pool.refresh(account.id),
                  setBusy,
                  refreshRateLimits
                )
              }
            />
          ))}
        </SortableContext>
      </DndContext>
      {pool.state?.error ? (
        <p className="py-2 text-xs text-destructive">{pool.state.error}</p>
      ) : null}
      <Button
        variant="outline"
        size="xs"
        className="mt-2"
        disabled={busy !== null && busy !== 'add'}
        onClick={() => {
          if (busy === 'add') {
            void pool.cancelAdd()
            return
          }
          void runAccountAction('add', () => pool.add(), setBusy, refreshRateLimits)
        }}
      >
        {busy === 'add' ? <Loader2 className="size-3 animate-spin" /> : <Plus className="size-3" />}
        {busy === 'add'
          ? t('auto.components.settings.CursorAccountsSection.cancelAdd', 'Cancel')
          : t('auto.components.settings.CursorAccountsSection.addAccount', 'Add account')}
      </Button>
    </div>
  )
}
