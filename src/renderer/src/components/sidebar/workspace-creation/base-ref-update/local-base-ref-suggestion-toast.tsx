import { useEffect, useRef, useState } from 'react'
import { showToastCard } from '@/lib/notifications/toast-history'
import { translate } from '@/i18n/i18n'
import { toastDurationMs } from '@/lib/notifications/toast-duration'
import { toast } from 'sonner'
import { Trans } from 'react-i18next'
import type { AppState } from '@/store/types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { LocalBaseRefUpdateSuggestion } from '#shared/worktree/base-refs/base-ref-drift-types'
import { Button } from '../../../ui/button'
import { NoticeCloseButton } from '../../../ui/notice-close-button'
import {
  KEEP_LOCAL_MAIN_UP_TO_DATE_SECTION_ID,
  getKeepLocalMainUpToDateTitle
} from '@/store/slices/worktrees/create/keep-local-main-up-to-date-setting'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'

type SuggestionToastDeps = {
  updateSettings: AppState['updateSettings']
  getSettings: () => AppState['settings']
  openSettingsPage: AppState['openSettingsPage']
  openSettingsTarget: AppState['openSettingsTarget']
  /** The host whose Settings own the switch; absent means this app. */
  settingsHostScope?: RuntimeClientTarget
}

const CONFIRMATION_TOAST_DURATION_MS = 6000

function settingsOwner(settingsHostScope?: RuntimeClientTarget): string {
  return settingsHostScope?.kind === 'environment' ? `:${settingsHostScope.environmentId}` : ''
}

function toastId(
  suggestion: LocalBaseRefUpdateSuggestion,
  settingsHostScope?: RuntimeClientTarget
): string {
  // One per settings owner: a server's prompt must not take over this app's, since each saves to its own host.
  return `local-base-ref-update-suggestion:${suggestion.baseRef}:${suggestion.localBranch}${settingsOwner(settingsHostScope)}`
}

// Settings owners whose prompt got "Not now": it offers an owner-wide setting, so it stays quiet until restart.
const deferredThisSession = new Set<string>()

function SuggestionToastConfirmedCard({
  suggestion,
  onOpenSettings,
  onDismiss
}: {
  suggestion: LocalBaseRefUpdateSuggestion
  onOpenSettings: () => void
  onDismiss: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const cardRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    cardRef.current?.focus()
  }, [])

  return (
    <div
      ref={cardRef}
      tabIndex={-1}
      data-toast-card
      className="relative flex w-full flex-col gap-3 rounded-xl border border-[var(--notice-border)] bg-[var(--notice-surface)] p-4 text-popover-foreground shadow-notice focus:outline-none"
    >
      <NoticeCloseButton
        label={t('auto.components.sidebar.local.base.ref.suggestion.toast.dismiss', 'Dismiss')}
        onClick={onDismiss}
      />
      <div className="min-w-0">
        <p className="text-[15px] font-semibold leading-[1.3] tracking-[-0.005em] text-popover-foreground [overflow-wrap:anywhere]">
          {t(
            'auto.components.sidebar.local.base.ref.suggestion.toast.confirmedTitle',
            'Auto-sync is on'
          )}
        </p>
        <p className="mt-0.5 text-[13px] leading-[1.45] text-[var(--notice-description)] [overflow-wrap:anywhere]">
          <Trans
            i18n={i18n}
            defaults={t(
              'auto.components.sidebar.local.base.ref.suggestion.toast.confirmedBody',
              'Orca updates {{branch}} when you create a workspace. <settings>Settings</settings>'
            )}
            values={{ branch: suggestion.localBranch }}
            components={{
              settings: (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="cursor-pointer rounded-sm text-[13px] text-[var(--notice-description)] underline underline-offset-2 hover:text-popover-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                />
              )
            }}
          />
        </p>
      </div>
    </div>
  )
}

function SuggestionToastPromptCard({
  suggestion,
  deps,
  onSaveStart,
  onSaveEnd,
  isDismissed,
  onConfirmed,
  onNotNow,
  onDismiss
}: {
  suggestion: LocalBaseRefUpdateSuggestion
  deps: SuggestionToastDeps
  onSaveStart: () => void
  onSaveEnd: () => void
  isDismissed: () => boolean
  onConfirmed: () => void
  onNotNow: () => void
  onDismiss: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [saving, setSaving] = useState(false)
  const { updateSettings, getSettings } = deps
  const keepLocalMainUpToDateTitle = getKeepLocalMainUpToDateTitle(t)

  const turnOn = (): void => {
    if (saving || isDismissed()) {
      return
    }
    setSaving(true)
    onSaveStart()
    void Promise.resolve(updateSettings({ refreshLocalBaseRefOnWorktreeCreate: true }))
      .then(() => {
        if (getSettings()?.refreshLocalBaseRefOnWorktreeCreate !== true) {
          throw new Error('settings_not_persisted')
        }
        onSaveEnd()
        if (!isDismissed()) {
          onConfirmed()
        }
      })
      .catch(() => {
        onSaveEnd()
        if (isDismissed()) {
          return
        }
        setSaving(false)
        toast.error(
          t(
            'auto.components.sidebar.local.base.ref.suggestion.toast.84c62e4d7f',
            'Could not turn on {{value0}}',
            { value0: keepLocalMainUpToDateTitle }
          ),
          {
            description: t(
              'auto.components.sidebar.local.base.ref.suggestion.toast.442552c656',
              'Open Settings and try again.'
            )
          }
        )
      })
  }

  return (
    <div
      data-toast-card
      className="relative flex w-full flex-col gap-3 rounded-xl border border-[var(--notice-border)] bg-[var(--notice-surface)] p-4 text-popover-foreground shadow-notice"
    >
      <NoticeCloseButton
        label={t('auto.components.sidebar.local.base.ref.suggestion.toast.dismiss', 'Dismiss')}
        disabled={saving}
        onClick={onDismiss}
      />
      <div className="min-w-0">
        <p className="text-[15px] font-semibold leading-[1.3] tracking-[-0.005em] text-popover-foreground [overflow-wrap:anywhere]">
          {t(
            'auto.components.sidebar.local.base.ref.suggestion.toast.promptTitle',
            'Keep {{branch}} up to date?',
            { branch: suggestion.localBranch }
          )}
        </p>
        <p className="mt-0.5 text-[13px] leading-[1.45] text-[var(--notice-description)] [overflow-wrap:anywhere]">
          <Trans
            i18n={i18n}
            defaults={t(
              'auto.components.sidebar.local.base.ref.suggestion.toast.promptBody',
              'Local {{branch}} is <count>{{count}} commits behind</count>. Orca can sync it so AI diffs stay accurate.',
              {
                count: suggestion.behind,
                defaultValue_one:
                  'Local {{branch}} is <count>{{count}} commit behind</count>. Orca can sync it so AI diffs stay accurate.'
              }
            )}
            values={{ branch: suggestion.localBranch }}
            components={{
              count: <strong className="font-semibold tabular-nums text-popover-foreground" />
            }}
          />
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button
          type="button"
          variant="ghost-muted"
          size="sm-notice"
          disabled={saving}
          onClick={onNotNow}
        >
          {t('auto.components.sidebar.local.base.ref.suggestion.toast.notNow', 'Not now')}
        </Button>
        <Button type="button" variant="default" size="sm-notice" disabled={saving} onClick={turnOn}>
          {t(
            'auto.components.sidebar.local.base.ref.suggestion.toast.keepUpToDate',
            'Keep up to date'
          )}
        </Button>
      </div>
    </div>
  )
}

export function showLocalBaseRefUpdateSuggestionToast(
  suggestion: LocalBaseRefUpdateSuggestion | undefined,
  deps: SuggestionToastDeps
): void {
  const owner = settingsOwner(deps.settingsHostScope)
  if (!suggestion || deferredThisSession.has(owner)) {
    return
  }

  const id = toastId(suggestion, deps.settingsHostScope)
  let inFlight = false
  let dismissed = false
  let skipPersistDismiss = false

  const dismissPromptPermanently = (): void => {
    if (inFlight) {
      return
    }
    toast.dismiss(id)
  }

  const dismissPromptForSession = (): void => {
    if (inFlight) {
      return
    }
    skipPersistDismiss = true
    deferredThisSession.add(owner)
    toast.dismiss(id)
  }

  const dismissConfirmed = (): void => {
    toast.dismiss(id)
  }

  const openSetting = (): void => {
    deps.openSettingsPage()
    deps.openSettingsTarget({
      pane: 'git',
      repoId: null,
      sectionId: KEEP_LOCAL_MAIN_UP_TO_DATE_SECTION_ID,
      ...(deps.settingsHostScope ? { hostScope: deps.settingsHostScope } : {})
    })
    toast.dismiss(id)
  }

  const onDismissPrompt = (): void => {
    dismissed = true
    if (inFlight || skipPersistDismiss) {
      return
    }
    if (deps.getSettings()?.refreshLocalBaseRefOnWorktreeCreate === true) {
      return
    }
    void Promise.resolve(deps.updateSettings({ localBaseRefSuggestionDismissed: true })).catch(
      () => {}
    )
  }

  const showConfirmed = (): void => {
    showToastCard(
      {
        title: translate(
          'auto.components.sidebar.local.base.ref.suggestion.toast.confirmedTitle',
          'Auto-sync is on'
        ),
        description: suggestion.localBranch
      },
      () => (
        <SuggestionToastConfirmedCard
          suggestion={suggestion}
          onOpenSettings={openSetting}
          onDismiss={dismissConfirmed}
        />
      ),
      {
        id,
        className: 'w-[var(--width)]',
        duration:
          toastDurationMs(deps.getSettings()?.notifications?.toastDuration) ??
          CONFIRMATION_TOAST_DURATION_MS,
        closeButton: false,
        dismissible: true,
        onDismiss: undefined
      }
    )
  }

  // Keep this one-time opt-in prompt visible until the user acts.
  toast.custom(
    () => (
      <SuggestionToastPromptCard
        suggestion={suggestion}
        deps={deps}
        onSaveStart={() => {
          inFlight = true
        }}
        onSaveEnd={() => {
          inFlight = false
        }}
        isDismissed={() => dismissed}
        onConfirmed={showConfirmed}
        onNotNow={dismissPromptForSession}
        onDismiss={dismissPromptPermanently}
      />
    ),
    {
      id,
      className: 'w-[var(--width)]',
      duration: Infinity,
      closeButton: false,
      dismissible: true,
      onDismiss: onDismissPrompt
    }
  )
}
