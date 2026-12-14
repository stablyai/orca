import { useState } from 'react'
import { Check } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import {
  selectResumeOnUsageReset,
  turnOnAutomaticAccountSwitching,
  type NativeChatUsageLimitAutoContinueState
} from './native-chat-usage-limit-auto-continue-setting'

/** Codex's one-click Auto-switch. Turning it on saves the setting and resumes this chat, so the
 *  host moves it to the next eligible account; turning it off goes back to resuming at the reset. */
export function UsageLimitAutoSwitchButton({
  auto,
  disabled = false
}: {
  auto: NativeChatUsageLimitAutoContinueState
  disabled?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const on = useAppStore((s) => s.settings?.automaticAccountSwitching === true)
  const [saving, setSaving] = useState(false)
  const busy = disabled || saving
  const toggle = (): void => {
    setSaving(true)
    void (on ? selectResumeOnUsageReset() : turnOnAutomaticAccountSwitching()).then((ok) => {
      setSaving(false)
      if (ok && !auto.resumeDisabled && (!on || auto.kind === 'cancelled')) {
        auto.resume?.()
      }
    })
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="outline-strong"
          size="xs"
          className="max-w-full"
          aria-pressed={on}
          aria-disabled={busy || undefined}
          aria-busy={saving || undefined}
          onClick={busy ? undefined : toggle}
        >
          {on && <Check aria-hidden="true" className="size-3.5 shrink-0" />}
          <span className="max-w-full truncate">
            {t('accounts.directory.autoShort', 'Auto-switch')}
          </span>
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {t(
          'accounts.directory.auto',
          'Try the next eligible account when a usage limit is reached.'
        )}
      </TooltipContent>
    </Tooltip>
  )
}
