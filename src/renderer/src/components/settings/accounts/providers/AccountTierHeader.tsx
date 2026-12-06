import { useId, useState } from 'react'
import { useDroppable } from '@dnd-kit/core'
import { Ellipsis } from 'lucide-react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { AccountTierBurn } from '../../../../../../shared/agent-accounts/account-tier-burn'
import type { ProviderAccountTier } from '../../../../../../shared/settings/provider-account-tiers'
import { Badge } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '../../../ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '../../../ui/popover'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'

export function AccountTierNameForm({
  title,
  name = '',
  disabled,
  save
}: {
  title: string
  name?: string
  disabled: boolean
  save: (name: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(name)
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        setDraft(name)
      }}
    >
      <PopoverTrigger asChild>
        <Button type="button" size="sm" variant="outline" disabled={disabled}>
          {title}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64">
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault()
            if (draft.trim()) {
              save(draft.trim())
              setOpen(false)
            }
          }}
        >
          <Label htmlFor={id}>{t('accounts.tiers.name', 'Tier name')}</Label>
          <Input id={id} value={draft} onChange={(event) => setDraft(event.target.value)} />
          <Button type="submit" size="sm" disabled={disabled || !draft.trim()}>
            {t('accounts.tiers.save', 'Save')}
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  )
}

export const tierDropId = (tierId: string | null): string =>
  tierId === null ? 'unassigned' : `tier:${tierId}`

export function AccountTierHeader({
  tier,
  burn,
  active,
  saving,
  reserveAllowed,
  setReserveAllowed,
  update,
  remove,
  moveUp,
  moveDown
}: {
  tier: ProviderAccountTier | null
  burn: AccountTierBurn | undefined
  active: boolean
  saving: boolean
  reserveAllowed: boolean
  setReserveAllowed: () => void
  update: (tier: ProviderAccountTier) => void
  remove: () => void
  moveUp?: () => void
  moveDown?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const { setNodeRef, isOver } = useDroppable({
    id: tierDropId(tier?.id ?? null),
    disabled: saving
  })
  return (
    <div className="border-t border-border">
      <div
        ref={setNodeRef}
        className={cn(
          'flex flex-wrap items-center justify-between gap-2 rounded-md py-2',
          isOver && 'bg-accent'
        )}
      >
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
            {tier?.name ?? t('accounts.tiers.unassigned', 'Unassigned')}
            {tier?.reserve && (
              <Badge variant="secondary">{t('accounts.tiers.reserve', 'Reserve')}</Badge>
            )}
            {active && tier?.reserve && (
              <Badge variant="outline">{t('accounts.tiers.reserveActive', 'Reserve active')}</Badge>
            )}
            {burn?.orderBreach && (
              <Badge variant="outline">
                {t('accounts.tiers.orderBreach', 'Higher tier has room')}
              </Badge>
            )}
          </div>
          {burn && (
            <p className="text-xs text-muted-foreground">
              {t('accounts.tiers.usable', '{{usable}} of {{total}} usable', {
                usable: burn.usable,
                total: burn.total
              })}
              {burn.weeklyUsedPercent !== null && (
                <>
                  {' '}
                  ·{' '}
                  {t('accounts.tiers.weekUsed', 'week {{percent}}% used', {
                    percent: burn.weeklyUsedPercent
                  })}
                </>
              )}
              {burn.nextResetAt !== null && (
                <>
                  {' '}
                  ·{' '}
                  {t('accounts.tiers.nextReset', 'next reset {{time}}', {
                    time: new Intl.DateTimeFormat(locale, {
                      weekday: 'short',
                      hour: 'numeric',
                      minute: '2-digit'
                    }).format(burn.nextResetAt)
                  })}
                </>
              )}
            </p>
          )}
        </div>
        {tier && (
          <div className="flex items-center gap-2">
            <AccountTierNameForm
              title={t('accounts.tiers.rename', 'Rename')}
              name={tier.name}
              disabled={saving}
              save={(name) => update({ ...tier, name })}
            />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  disabled={saving}
                  aria-label={t('accounts.tiers.actions', 'Actions for {{name}}', {
                    name: tier.name
                  })}
                >
                  <Ellipsis />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuCheckboxItem
                  checked={tier.reserve}
                  onCheckedChange={(reserve) => update({ ...tier, reserve })}
                >
                  {t('accounts.tiers.reserve', 'Reserve')}
                </DropdownMenuCheckboxItem>
                <DropdownMenuItem disabled={!moveUp} onSelect={moveUp}>
                  {t('accounts.order.moveUp', 'Move up')}
                </DropdownMenuItem>
                <DropdownMenuItem disabled={!moveDown} onSelect={moveDown}>
                  {t('accounts.order.moveDown', 'Move down')}
                </DropdownMenuItem>
                <DropdownMenuItem variant="destructive" onSelect={remove}>
                  {t('accounts.tiers.delete', 'Delete tier')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </div>
      {tier?.reserve && (
        <SettingsSwitchRow
          label={t('accounts.tiers.useReserve', 'Use in a crunch')}
          checked={reserveAllowed}
          onChange={setReserveAllowed}
          disabled={saving}
        />
      )}
    </div>
  )
}
