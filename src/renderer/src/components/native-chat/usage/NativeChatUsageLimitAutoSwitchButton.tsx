import { useState } from 'react'
import { Switch } from '@/components/ui/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { isAutomaticSwitchingOn } from '#shared/settings/automatic-account-switching'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  selectResumeOnUsageReset,
  turnOnAutomaticAccountSwitching,
  type NativeChatUsageLimitAutoContinueState
} from './native-chat-usage-limit-auto-continue-setting'

/** Codex's one-click Auto-switch. Turning it on saves the setting and resumes this chat, so the
 *  host moves it to the next eligible account; turning it off goes back to resuming at the reset. */
export function UsageLimitAutoSwitchButton({
  auto,
  agent,
  disabled = false
}: {
  auto: NativeChatUsageLimitAutoContinueState
  agent?: string
  disabled?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const on = useAppStoreKey('settings', (settings) => isAutomaticSwitchingOn(settings, agent))
  const [saving, setSaving] = useState(false)
  const busy = disabled || saving
  const toggle = (): void => {
    setSaving(true)
    void (on ? selectResumeOnUsageReset(agent) : turnOnAutomaticAccountSwitching(agent)).then(
      (ok) => {
        setSaving(false)
        if (ok && !auto.resumeDisabled && (!on || auto.kind === 'cancelled')) {
          auto.resume?.()
        }
      }
    )
  }
  return (
    <Tooltip>
      <label className="flex h-6 min-w-0 cursor-pointer items-center gap-1.5 px-1.5 text-xs font-medium text-foreground select-none has-aria-disabled:cursor-not-allowed">
        <span className="truncate">{t('accounts.directory.autoShort', 'Auto-switch')}</span>
        {/* Keep the tooltip's open state from overriding the switch track's checked state. */}
        <TooltipTrigger asChild data-state={on ? 'checked' : 'unchecked'}>
          <Switch
            size="compact"
            checked={on}
            aria-disabled={busy || undefined}
            pending={saving ? 'saving' : undefined}
            onCheckedChange={busy ? undefined : toggle}
          />
        </TooltipTrigger>
      </label>
      <TooltipContent side="top" sideOffset={4}>
        {t(
          'accounts.directory.auto',
          'Try the next eligible account when a usage limit is reached.'
        )}
      </TooltipContent>
    </Tooltip>
  )
}
