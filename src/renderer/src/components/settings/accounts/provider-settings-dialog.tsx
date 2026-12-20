import { useCallback, useRef, useState } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import {
  antigravityAccountSwitchCopy,
  claudeAccountSwitchCopy
} from '@/lib/provider-accounts/account-switch-copy'
import { useSettingsTargetReveal } from '../section-layout/settings-target-highlight'
import { Button } from '../../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '../../ui/dialog'
import type { AutomaticAccountSwitchProvider } from '#shared/agent-accounts/automatic-switch-providers'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import type { AccountsPaneSectionModel } from './accounts-pane-types'
import {
  ClaudeOAuthUsageSetting,
  type ClaudeOAuthUsageFocusState
} from './claude/claude-oauth-usage-setting'
import { RunningSessionSwitchSetting } from './running-session-switch-setting'

function focusSettingsControl(event: Event, target: 'dialog' | 'terminals' | 'polling'): boolean {
  if (!(event.currentTarget instanceof HTMLElement)) {
    return false
  }
  const control = event.currentTarget.querySelector<HTMLElement>(
    target === 'polling' ? '#claude-oauth-usage' : '[role="combobox"], [role="switch"]'
  )
  if (control && !control.matches(':disabled')) {
    event.preventDefault()
    control.focus()
    return true
  }
  return false
}

// oxlint-disable-next-line max-lines-per-function -- provider settings sections stay together in this dialog
export function ProviderSettings({
  provider,
  model,
  canRotate
}: {
  provider: AutomaticAccountSwitchProvider
  /** Whether there are two or more accounts to switch between here. */
  canRotate: boolean
  model: AccountsPaneSectionModel
}) {
  const t = useTranslate()
  const {
    settings,
    updateSettings,
    accountRuntime,
    isRemoteAccountScope,
    recordFeatureInteraction
  } = model
  const onHost = accountRuntime.runtime === 'host'
  const claude = provider === 'claude'
  const claudeLocal = claude && !isRemoteAccountScope
  const agy = provider === 'antigravity' && !isRemoteAccountScope && onHost
  const [target, setTarget] = useState<'dialog' | 'terminals' | 'polling' | null>(null)
  const dialogContentRef = useRef<HTMLDivElement>(null)
  const pendingPollingFocusRef = useRef(false)
  const awaitingDefaultFocusRef = useRef(false)
  const defaultFocusedElementRef = useRef<Element | null>(null)
  const clearPendingPollingFocus = useCallback(() => {
    pendingPollingFocusRef.current = false
    awaitingDefaultFocusRef.current = false
    defaultFocusedElementRef.current = null
  }, [])
  const handleClaudeOAuthFocusStateChange = useCallback(
    (state: ClaudeOAuthUsageFocusState) => {
      if (state === 'loading' || !pendingPollingFocusRef.current) {
        return
      }
      const initialFocus = defaultFocusedElementRef.current
      clearPendingPollingFocus()
      if (state !== 'ready') {
        return
      }
      const dialog = dialogContentRef.current
      if (!dialog) {
        return
      }
      const active = document.activeElement
      const stillOnInitialFocus =
        initialFocus !== null
          ? active === initialFocus
          : active === dialog || active === document.body || active === null
      if (!stillOnInitialFocus) {
        return
      }
      const control = dialog.querySelector<HTMLElement>('#claude-oauth-usage')
      if (control && !control.matches(':disabled')) {
        control.focus()
      }
    },
    [clearPendingPollingFocus]
  )
  const terminals = useSettingsTargetReveal<HTMLSpanElement>(() => setTarget('terminals'))
  const polling = useSettingsTargetReveal<HTMLSpanElement>(() => setTarget('polling'))
  const label = t('accounts.directory.settings', '{{provider}} settings', {
    provider: getAgentLabel(provider)
  })
  const off = model.switchingProviders?.isOff(provider) === true
  const switching = canRotate ? model.switchingProviders : undefined
  const about =
    provider === 'codex'
      ? t('accounts.directory.codexSessions', 'Only new Codex sessions use the selected account.')
      : provider !== 'antigravity'
        ? null
        : !onHost
          ? t(
              'accounts.antigravity.terminalDescription',
              "Uses agy's own saved accounts. Switching applies to new agy sessions."
            )
          : model.accountVisibilityOptions.ownerPlatform === 'win32'
            ? t(
                'accounts.antigravity.descriptionWindows',
                'Chats and agy share Google accounts. Switching changes the host’s default agy login. Chats can also use a Gemini API key or gcloud.'
              )
            : t(
                'accounts.antigravity.description',
                'Chats and agy share Google accounts. Chats can also use a Gemini API key or gcloud.'
              )
  if (!about && !claude && !switching) {
    return null
  }
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) {
          clearPendingPollingFocus()
        }
        setTarget(open ? 'dialog' : null)
      }}
    >
      {(claudeLocal || agy) && (
        <span hidden id={`accounts-${provider}-terminals`} ref={terminals} />
      )}
      {claude && <span hidden id="accounts-claude-polling" ref={polling} />}
      <Tooltip>
        <TooltipTrigger asChild>
          <DialogTrigger asChild>
            <Button size="icon-sm" variant="ghost-muted-inset" aria-label={label}>
              <SlidersHorizontal />
            </Button>
          </DialogTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {label}
        </TooltipContent>
      </Tooltip>
      <DialogContent
        ref={dialogContentRef}
        scrollable
        className="sm:max-w-xl"
        onOpenAutoFocus={(event) => {
          clearPendingPollingFocus()
          if (target !== 'polling' && target !== 'terminals') {
            return
          }
          if (focusSettingsControl(event, target)) {
            return
          }
          if (target === 'polling') {
            const dialog = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
            pendingPollingFocusRef.current = true
            awaitingDefaultFocusRef.current = true
            queueMicrotask(() => {
              if (awaitingDefaultFocusRef.current) {
                awaitingDefaultFocusRef.current = false
                const active = document.activeElement
                if (dialog && active && dialog.contains(active)) {
                  defaultFocusedElementRef.current = active
                }
              }
            })
          }
        }}
        onFocusCapture={(event) => {
          if (!pendingPollingFocusRef.current) {
            return
          }
          if (awaitingDefaultFocusRef.current) {
            awaitingDefaultFocusRef.current = false
            defaultFocusedElementRef.current = event.target
            return
          }
          if (event.target !== defaultFocusedElementRef.current) {
            clearPendingPollingFocus()
          }
        }}
        onPointerDownCapture={() => {
          if (pendingPollingFocusRef.current) {
            clearPendingPollingFocus()
          }
        }}
        onKeyDownCapture={() => {
          if (pendingPollingFocusRef.current) {
            clearPendingPollingFocus()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
          {/* "This device" says nothing; another machine or WSL does. */}
          <DialogDescription className={isRemoteAccountScope || !onHost ? undefined : 'sr-only'}>
            {accountRuntime.label}
          </DialogDescription>
        </DialogHeader>
        <div className="divide-y border-y">
          {about && <p className="py-3 text-sm">{about}</p>}
          {claude && (
            <>
              {claudeLocal && (
                <RunningSessionSwitchSetting
                  copy={claudeAccountSwitchCopy(t)}
                  value={settings.claudeAccountSwitchRunningSessions}
                  onChange={(value) =>
                    updateSettings({ claudeAccountSwitchRunningSessions: value })
                  }
                />
              )}
              <ClaudeOAuthUsageSetting
                settings={settings}
                updateSettings={updateSettings}
                accountOwner={model.accountOwner}
                recordFeatureInteraction={recordFeatureInteraction}
                onFocusStateChange={handleClaudeOAuthFocusStateChange}
              />
            </>
          )}
          {agy && (
            <RunningSessionSwitchSetting
              copy={antigravityAccountSwitchCopy(t)}
              value={settings.antigravityAccountSwitchRunningSessions}
              onChange={(value) =>
                updateSettings({ antigravityAccountSwitchRunningSessions: value })
              }
            />
          )}
          {switching && (
            <SettingsSwitchRow
              className="py-3"
              label={t('accounts.automaticSwitch.title', 'Switch accounts automatically')}
              checked={!off}
              onChange={(on) => switching.save(provider, on)}
            />
          )}
        </div>
        <DialogFooter>
          <DialogClose asChild>
            <Button>{t('accounts.directory.done', 'Done')}</Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
