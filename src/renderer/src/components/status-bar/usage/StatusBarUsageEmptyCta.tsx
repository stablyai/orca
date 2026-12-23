import React, { useCallback } from 'react'
import { BarChart3 } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { Button } from '@/components/ui/button'
import { EyeOffDismissButton } from '@/components/dismiss/EyeOffDismissButton'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { ClaudeIcon, OpenAIIcon, OpenCodeGoIcon } from '../accounts/provider-icons'
import { useTranslate } from '@/i18n/use-translate'
import { getUsageOwnerHostScope, type RemoteUsageOwner } from './use-owner-usage-rate-limits'
import { appStoreActions } from '@/store/actions'

// Name the empty usage surface and route setup to its owning host; client-local setup cannot fill a remote bar.
export function StatusBarUsageEmptyCta({
  remoteOwner,
  onBeforeOpen
}: {
  remoteOwner: RemoteUsageOwner | null
  onBeforeOpen?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const openSettingsPage = appStoreActions.openSettingsPage
  const openSettingsTarget = appStoreActions.openSettingsTarget
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction
  const dismissUsageEmptyState = appStoreActions.dismissUsageEmptyState

  // Open all providers because a new user has no provider selection yet.
  const handleOpenSettings = useCallback(() => {
    recordFeatureInteraction('usage-tracking')
    const hostScope = getUsageOwnerHostScope(remoteOwner)
    if (!hostScope) {
      return
    }
    onBeforeOpen?.()
    openSettingsTarget({
      pane: 'accounts',
      repoId: null,
      hostScope
    })
    openSettingsPage()
  }, [onBeforeOpen, openSettingsPage, openSettingsTarget, recordFeatureInteraction, remoteOwner])

  const label = remoteOwner
    ? t('auto.components.status.bar.StatusBarUsageEmptyCta.remoteLabel', 'No usage on {{host}}', {
        host: remoteOwner.label
      })
    : t('auto.components.status.bar.StatusBarUsageEmptyCta.d663430cf9', 'Configure usage tracking')

  const handleHide = useCallback(() => {
    dismissUsageEmptyState()
  }, [dismissUsageEmptyState])

  // Mirror the setup-guide dismiss control so hiding this teaching CTA stays recognizable.
  const hideButton = (
    <EyeOffDismissButton
      label={t(
        'auto.components.status.bar.StatusBarUsageEmptyCta.9a542f46c7',
        'Hide from status bar'
      )}
      onClick={handleHide}
      className="-mr-1 -mt-0.5"
    />
  )

  const disabled = getUsageOwnerHostScope(remoteOwner) === null
  const trigger = (
    <button
      type="button"
      disabled={disabled}
      onClick={onBeforeOpen ? undefined : handleOpenSettings}
      aria-label={label}
      className="inline-flex h-5 cursor-pointer items-center gap-1.5 rounded px-1.5 text-xs font-normal text-muted-foreground transition-colors hover:bg-accent/70 hover:text-foreground"
    >
      <BarChart3 className="size-3.5" />
      {/* Why "--" when remote: an empty host is a placeholder like the chips' "--"; the card says why. */}
      <span>{remoteOwner ? '--' : label}</span>
    </button>
  )
  return (
    <HoverCard openDelay={150} closeDelay={80}>
      <HoverCardTrigger asChild>
        {onBeforeOpen ? (
          <DropdownMenuItem asChild disabled={disabled} onSelect={handleOpenSettings}>
            {trigger}
          </DropdownMenuItem>
        ) : (
          trigger
        )}
      </HoverCardTrigger>
      <HoverCardContent side="top" align="start" sideOffset={8} className="w-[260px] p-2.5">
        {remoteOwner ? (
          // Why this short: the bar already says the workspace is remote; the card names the host and the fix.
          <div className="text-xs leading-[1.45]">
            <div className="flex items-center gap-2">
              <div
                className="min-w-0 flex-1 truncate font-semibold text-foreground"
                title={remoteOwner.label}
              >
                {remoteOwner.label}
              </div>
              {hideButton}
            </div>
            <p className="mt-1 text-muted-foreground">
              {t(
                'auto.components.status.bar.StatusBarUsageEmptyCta.remoteNoUsageYet',
                'No usage yet. Sign in there.'
              )}
            </p>
            <div className="mt-2.5 flex justify-end">
              <Button
                type="button"
                variant="default"
                size="xs"
                disabled={disabled}
                onClick={handleOpenSettings}
              >
                {t('auto.components.status.bar.StatusBarUsageEmptyCta.remoteAccounts', 'Accounts')}
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-2 text-xs leading-[1.45]">
            <div className="flex items-start justify-between gap-2">
              <div className="font-semibold text-foreground">
                {t(
                  'auto.components.status.bar.StatusBarUsageEmptyCta.84c3b15dca',
                  'Agent usage limits'
                )}
              </div>
              {hideButton}
            </div>
            <p className="text-muted-foreground">
              {t(
                'auto.components.status.bar.StatusBarUsageEmptyCta.97957ad3a3',
                'Connect your AI provider accounts to see their usage in real time and easily switch between accounts.'
              )}
            </p>
            {/* Name the provider set so setup does not imply support for only one agent. */}
            <div className="flex items-center gap-1.5 text-muted-foreground">
              <span>
                {t('auto.components.status.bar.StatusBarUsageEmptyCta.caa0f39811', 'Supports:')}
              </span>
              <ClaudeIcon size={13} />
              <OpenAIIcon size={13} />
              <AgentIcon agent="gemini" size={13} />
              <OpenCodeGoIcon size={13} />
              <AgentIcon agent="kimi" size={13} />
            </div>
            <Button
              type="button"
              variant="default"
              size="sm"
              disabled={disabled}
              onClick={handleOpenSettings}
              className="mt-0.5 h-7 w-full text-xs"
            >
              {t(
                'auto.components.status.bar.StatusBarUsageEmptyCta.828c764a79',
                'Connect an account'
              )}
            </Button>
          </div>
        )}
      </HoverCardContent>
    </HoverCard>
  )
}
