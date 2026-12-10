import { useTransition } from 'react'
import { closestCenter, DndContext, PointerSensor, useSensor, useSensors } from '@dnd-kit/core'
import { arrayMove, SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { useTranslate } from '@/i18n/use-translate'
import { createNonSecureContextUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import {
  accountOrderAfterTierDrop,
  accountTierRank,
  withShownAccountTiers
} from '../../../../../../shared/agent-accounts/account-tier-order'
import {
  applyProviderAccountViewOrder,
  normalizeProviderAccountOrder,
  type OrderedAccountProvider
} from '../../../../../../shared/agent-accounts/provider-account-order'
import { getCodexAccountDisplayDetail } from '../../../../../../shared/agent-accounts/codex-account-display-label'
import { getClaudeOrganizationLabel } from '../../../../../../shared/agent-accounts/managed-account-display-names'
import type {
  ClaudeManagedAccountSummary,
  CodexManagedAccountSummary
} from '../../../../../../shared/agent-accounts/managed-account-types'
import type { AccountTiers } from '../../../../../../shared/settings/provider-account-tiers'
import { Badge } from '../../../ui/badge'
import { DropdownMenuItem } from '../../../ui/dropdown-menu'
import { SettingsGroupSubsection } from '../../section-layout/SettingsGroup'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'
import { SortableAccountRow } from '../sortable-account-rows'
import { AccountTierHeader, AccountTierNameForm, tierDropId } from './AccountTierHeader'
import type {
  AccountTierSettings,
  useAutomaticAccountSwitching
} from './AutomaticAccountSwitchingSetting'

type TierSettingsState = NonNullable<
  NonNullable<ReturnType<typeof useAutomaticAccountSwitching>>['tiers']
>

const EMPTY_TIERS: AccountTiers = { tiers: [], accountTier: {} }
const accountDragId = (id: string) => `account:${id}`

export function AccountTierEditor({
  model,
  tiers
}: {
  model: AccountsPaneSectionModel
  tiers: TierSettingsState
}): React.JSX.Element | null {
  const [saving, startTransition] = useTransition()
  if (model.accountRuntime.runtime !== 'host') {
    return null
  }
  const settings = {
    value: tiers.value,
    saving: saving || model.accountOrder?.saving === true,
    save: (patch: AccountTierSettings) => {
      if (!saving) {
        startTransition(() => tiers.save(patch))
      }
    }
  }
  return (
    <>
      <ProviderAccountTiers provider="claude" model={model} settings={settings} />
      <ProviderAccountTiers provider="codex" model={model} settings={settings} />
    </>
  )
}

function ProviderAccountTiers({
  provider,
  model,
  settings: { value, saving, save }
}: {
  provider: OrderedAccountProvider
  model: AccountsPaneSectionModel
  settings: {
    value: AccountTierSettings
    saving: boolean
    save: (patch: AccountTierSettings) => void
  }
}): React.JSX.Element | null {
  const t = useTranslate()
  const claude = provider === 'claude'
  const state = claude ? model.claudeAccounts : model.codexAccounts
  // The switch only moves between this host's own accounts, so WSL accounts take no tier.
  const visible = (claude ? model.visibleClaudeAccounts : model.visibleCodexAccounts).filter(
    (account) =>
      ('authMethod' in account ? account.managedAuthRuntime : account.managedHomeRuntime) !== 'wsl'
  )
  const activeId = state.activeAccountIdsByRuntime
    ? state.activeAccountIdsByRuntime.host
    : state.activeAccountId
  const config = value.providerAccountTiers?.[provider] ?? EMPTY_TIERS
  const savedOrder = model.accountOrder?.value[provider]
  const reserveAllowed = value.reserveAllowed?.[provider] === true
  const { pausedAccounts } = model
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))
  if (!visible.length && !config.tiers.length) {
    return null
  }
  const ordered = normalizeProviderAccountOrder<
    ClaudeManagedAccountSummary | CodexManagedAccountSummary
  >(visible, savedOrder)
  const groups = [
    ...(ordered.some(({ id }) => accountTierRank(config, id) === -1) ? [null] : []),
    ...config.tiers
  ].map((tier) => ({
    tier,
    accounts: ordered.filter(
      ({ id }) =>
        config.tiers[accountTierRank(config, id)] === tier ||
        (tier === null && accountTierRank(config, id) === -1)
    )
  }))
  const orderedIds = ordered.map(({ id }) => id)
  const saveConfig = (next: AccountTiers) => save({ providerAccountTiers: { [provider]: next } })
  const place = (accountId: string, targetTier: string | null, targetAccount?: string) => {
    if (targetTier !== (config.accountTier[accountId] ?? null)) {
      const accountTier = Object.fromEntries(
        Object.entries(config.accountTier).filter(([id]) => id !== accountId)
      )
      saveConfig({
        ...config,
        accountTier: targetTier === null ? accountTier : { ...accountTier, [accountId]: targetTier }
      })
    }
    const next =
      targetAccount === undefined
        ? undefined
        : accountOrderAfterTierDrop(config, orderedIds, accountId, targetAccount)
    if (next) {
      model.accountOrder?.save?.(
        provider,
        applyProviderAccountViewOrder(state.accounts, savedOrder, next)
      )
    }
  }
  // An edit to the tiers themselves first saves each account in the tier that shows it.
  const saveTiers = (tiers: AccountTiers['tiers']) =>
    saveConfig({ ...withShownAccountTiers(config, orderedIds), tiers })
  return (
    <SettingsGroupSubsection
      title={
        claude
          ? t('auto.components.settings.AccountsPane.26ef4b55be', 'Claude')
          : t('auto.components.settings.AccountsPane.ef91cfa06b', 'Codex')
      }
      action={
        <AccountTierNameForm
          title={t('accounts.tiers.add', 'Add tier')}
          disabled={saving}
          save={(name) =>
            saveConfig({
              ...config,
              tiers: [...config.tiers, { id: createNonSecureContextUuid(), name, reserve: false }]
            })
          }
        />
      }
    >
      {!!config.tiers.length && (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={({ active, over }) => {
            if (!over || active.id === over.id || saving) {
              return
            }
            const account = ordered.find(({ id }) => accountDragId(id) === active.id)
            const target = ordered.find(({ id }) => accountDragId(id) === over.id)
            const group = groups.find(
              ({ tier, accounts }) =>
                tierDropId(tier?.id ?? null) === over.id ||
                accounts.some(({ id }) => id === target?.id)
            )
            if (account && group) {
              place(account.id, group.tier?.id ?? null, target?.id)
            }
          }}
        >
          <SortableContext
            items={groups.flatMap(({ accounts }) => accounts.map(({ id }) => accountDragId(id)))}
            strategy={verticalListSortingStrategy}
          >
            {groups.map(({ tier, accounts }) => {
              const index = tier ? config.tiers.indexOf(tier) : -1
              const reorder = (to: number) => saveTiers(arrayMove(config.tiers, index, to))
              return (
                <section key={tierDropId(tier?.id ?? null)} className="pb-2">
                  <AccountTierHeader
                    tier={tier}
                    active={accounts.some(({ id }) => id === activeId)}
                    saving={saving}
                    reserveAllowed={reserveAllowed}
                    setReserveAllowed={() =>
                      save({ reserveAllowed: { [provider]: !reserveAllowed } })
                    }
                    update={(next) =>
                      saveTiers(
                        config.tiers.map((current) => (current.id === next.id ? next : current))
                      )
                    }
                    remove={() =>
                      saveConfig({
                        tiers: config.tiers.filter((current) => current.id !== tier?.id),
                        accountTier: Object.fromEntries(
                          Object.entries(config.accountTier).filter(([, id]) => id !== tier?.id)
                        )
                      })
                    }
                    moveUp={index > 0 ? () => reorder(index - 1) : undefined}
                    moveDown={
                      index >= 0 && index < config.tiers.length - 1
                        ? () => reorder(index + 1)
                        : undefined
                    }
                  />
                  {accounts.map((account, row) => {
                    const detail =
                      'authMethod' in account
                        ? getClaudeOrganizationLabel(account, (suffix) =>
                            t('accounts.tiers.organizationSuffix', 'Organization ···{{suffix}}', {
                              suffix
                            })
                          )
                        : getCodexAccountDisplayDetail(account, model.codexAccounts.accounts)
                    return (
                      <SortableAccountRow
                        key={account.id}
                        id={accountDragId(account.id)}
                        label={account.email}
                        saving={saving}
                        moveUp={
                          row > 0
                            ? () => place(account.id, tier?.id ?? null, accounts[row - 1].id)
                            : undefined
                        }
                        moveDown={
                          row < accounts.length - 1
                            ? () => place(account.id, tier?.id ?? null, accounts[row + 1].id)
                            : undefined
                        }
                        extraActions={config.tiers
                          .filter(({ id }) => id !== tier?.id)
                          .map((target) => (
                            <DropdownMenuItem
                              key={target.id}
                              onSelect={() => place(account.id, target.id)}
                            >
                              {t('accounts.tiers.moveTo', 'Move to {{name}}', {
                                name: target.name
                              })}
                            </DropdownMenuItem>
                          ))}
                        render={(handle) => (
                          <div className="relative flex min-h-9 items-center justify-between gap-2 rounded-md py-1 pl-7 hover:bg-accent">
                            {handle}
                            <span className="min-w-0 break-words text-sm">
                              {[account.email, detail].filter(Boolean).join(' · ')}
                            </span>
                            {account.id === activeId && (
                              <Badge variant="secondary">
                                {t('accounts.tiers.active', 'Active')}
                              </Badge>
                            )}
                            {pausedAccounts?.isPaused(provider, account.id) && (
                              <Badge variant="outline">
                                {t('accounts.tiers.paused', 'Paused')}
                              </Badge>
                            )}
                          </div>
                        )}
                        t={t}
                      />
                    )
                  })}
                </section>
              )
            })}
          </SortableContext>
        </DndContext>
      )}
    </SettingsGroupSubsection>
  )
}
