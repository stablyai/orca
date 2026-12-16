import { useState } from 'react'
import { toast } from 'sonner'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getManagedAccountDisplayName } from '../../../../../shared/agent-accounts/managed-account-display-names'
import { switchDestinationBlock } from '../../../../../shared/agent-accounts/switch-destination'
import type { OrderedAccountProvider } from '../../../../../shared/agent-accounts/provider-account-order'
import type { ChatPoolMode } from '../../../../../shared/agent-accounts/native-chat-account-routing'

export function NativeChatAccountRouting({
  provider,
  sessionId,
  onSaved
}: {
  onSaved: () => void
  provider: OrderedAccountProvider
  sessionId: string
}) {
  const t = useTranslate()
  const settings = useAppStoreKey('settings')
  const [saving, setSaving] = useState(false)
  if (!settings) {
    return null
  }
  const routing = settings.nativeChatAccountRouting
  const config = routing?.[provider]
  const pin = config?.pins?.[sessionId]
  const saved =
    provider === 'claude' ? settings.claudeManagedAccounts : settings.codexManagedAccounts
  const paused = new Set<string>()
  const accounts = saved.filter((account) => !switchDestinationBlock(account, paused))
  if (!accounts.length && !pin && !config?.mode) {
    return null
  }
  const automatic = settings.automaticAccountSwitching === true
  const mode = automatic ? (config?.mode ?? 'selected') : 'selected'
  const save = async (change: { mode: ChatPoolMode } | { pins: Record<string, string> }) => {
    setSaving(true)
    try {
      await appStoreActions.updateSettingsOrThrow({
        nativeChatAccountRouting: { ...routing, [provider]: { ...config, ...change } }
      })
      onSaved()
    } catch {
      toast.error(t('chat.routing.saveError', 'Could not save account routing'))
    }
    setSaving(false)
  }
  const poolLabel = t('chat.routing.pool', 'All {{provider}} chats', {
    provider: provider === 'claude' ? 'Claude' : 'Codex'
  })
  const chatLabel = t('chat.routing.chat', 'This chat')
  return (
    <div className="space-y-3 border-t border-sidebar-border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm">{poolLabel}</span>
        <Select
          value={mode}
          disabled={saving || !automatic}
          onValueChange={(value) => {
            if (value === 'selected' || value === 'sequential' || value === 'spread') {
              void save({ mode: value })
            }
          }}
        >
          <SelectTrigger size="sm" aria-label={poolLabel} className="w-56 max-w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="selected">
              {t('chat.routing.selected', 'Follow Orca selection')}
            </SelectItem>
            <SelectItem value="sequential">
              {t('chat.routing.sequential', 'One account at a time')}
            </SelectItem>
            <SelectItem value="spread">
              {t('chat.routing.spread', 'Spread across accounts')}
            </SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm">{chatLabel}</span>
        <Select
          value={pin ? `pin:${pin}` : 'inherit'}
          disabled={saving}
          onValueChange={(value) => {
            const pins = { ...config?.pins }
            if (value === 'inherit') {
              delete pins[sessionId]
            } else {
              pins[sessionId] = value.slice(4)
            }
            void save({ pins })
          }}
        >
          <SelectTrigger size="sm" aria-label={chatLabel} className="w-56 max-w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="inherit">{t('chat.routing.inherit', 'Use chat default')}</SelectItem>
            {pin && !accounts.some((a) => a.id === pin) && (
              <SelectItem disabled value={`pin:${pin}`}>
                {t('chat.routing.missing', 'Account unavailable')}
              </SelectItem>
            )}
            {accounts.map((account) => (
              <SelectItem key={account.id} value={`pin:${account.id}`}>
                {getManagedAccountDisplayName(
                  settings.managedAccountDisplayNames,
                  provider,
                  account.id
                ) ?? account.email}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <p className="text-xs text-muted-foreground">
        {pin
          ? t(
              'chat.routing.pinned',
              'This chat will wait for the chosen account if it reaches a limit.'
            )
          : !automatic
            ? t(
                'chat.routing.enable',
                'Turn on automatic switching in Accounts to pool saved accounts.'
              )
            : mode === 'spread'
              ? t(
                  'chat.routing.spreadHint',
                  'Distribute chats across saved accounts. Each chat stays on its account while it has quota.'
                )
              : mode === 'sequential'
                ? t(
                    'chat.routing.sequentialHint',
                    'Use the selected account first, then the next available saved account in order.'
                  )
                : t('chat.routing.defaultHint', 'Chats follow the account selected in Orca.')}{' '}
        {t('chat.routing.boundary', 'Changes apply at the next safe turn.')}
      </p>
    </div>
  )
}
