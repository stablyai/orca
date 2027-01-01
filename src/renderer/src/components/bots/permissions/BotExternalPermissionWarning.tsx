import React, { useContext, useState } from 'react'
import { ShieldAlert, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { updateBot } from '@/lib/bot-catalog'
import { botSettingsKey, setBotSettingsPlace } from '@/lib/bots/settings/bot-settings-place'
import { appStoreActions } from '@/store/actions'
import type { Bot } from '#shared/bot-types'
import type { BotExternalReachReason } from '#shared/bots/permissions/bot-external-reach-policy'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface
} from '#shared/native-chat/input/native-chat-session-options'
import type { BotUpdateParams } from '#shared/rpc-contract/bots-params'
import { botErrorMessage } from '../core/bot-presentation'
import { SettingsControlsOffContext } from '../settings-view/BotSettingsRows'
import {
  sessionPermissionModeFromSnapshot,
  sessionSafeApprovalModeFromSnapshot
} from './bot-external-reach-ui-state'
import { useBotExternalReachRisk } from './use-bot-external-reach-risk'

export type BotChatHeaderSessionOptions = {
  snapshot?: readonly SessionOptionDescriptor[] | null
  surface?: Pick<SessionOptionsSurface, 'setOption'> | null
}

type Update = (updates: BotUpdateParams['updates']) => Promise<Bot | null>

function openBotPermissionsPanel(bot: Bot): void {
  setBotSettingsPlace('panel', { botKey: botSettingsKey(bot), page: 'permissions' })
  appStoreActions.setRightSidebarTab('bot-activity')
  appStoreActions.setRightSidebarOpen(true)
}

function autoDowngradeNoticeText(
  reason: BotExternalReachReason,
  name: string,
  t: Translate
): string {
  switch (reason) {
    case 'connector':
      return t(
        'bots.permissions.autoDowngradedConnector',
        'Switched to Ask for approval because {{name}} now has an external connector. You can change this anytime in Permissions.',
        { name }
      )
    case 'who-can-ask':
      return t(
        'bots.permissions.autoDowngradedWhoCanAsk',
        'Switched to Ask for approval because other people can now ask {{name}}. You can change this anytime in Permissions.',
        { name }
      )
    case 'automation':
      return t(
        'bots.permissions.autoDowngradedAutomation',
        'Switched to Ask for approval because {{name}} now runs on external input. You can change this anytime in Permissions.',
        { name }
      )
  }
}

/** Calm warning pill in a bot's chat header whenever it combines external reach with Full access. */
export function BotExternalFullAccessPill({
  bot,
  sessionOptions
}: {
  bot: Bot
  sessionOptions?: BotChatHeaderSessionOptions
}): React.JSX.Element | null {
  const t = useTranslate()
  const sessionPermissionMode = sessionPermissionModeFromSnapshot(sessionOptions?.snapshot)
  const { isRisky, isExternalFullAccess, pendingPermissionSync, asksNoApprovals, safeMode } =
    useBotExternalReachRisk(bot, sessionPermissionMode)
  const pendingSyncOnly = pendingPermissionSync && !isExternalFullAccess
  const sessionSafeMode = sessionOptions?.surface
    ? sessionSafeApprovalModeFromSnapshot(sessionOptions.snapshot, safeMode)
    : safeMode
  const canSwitch = sessionOptions?.surface ? sessionSafeMode !== null : safeMode !== null
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  if (!isRisky || bot.shareViewer) {
    return null
  }
  const switchToSafeMode = (): void => {
    if (!canSwitch) {
      return
    }
    setSaving(true)
    const run = async (): Promise<boolean> => {
      if (safeMode && (bot.permissionMode !== safeMode || bot.pendingAutoDowngradePermissionSync)) {
        const updated = await updateBot(bot, { permissionMode: safeMode })
        if (updated?.pendingAutoDowngradePermissionSync) {
          return false
        }
      }
      if (sessionOptions?.surface && sessionSafeMode) {
        const result = await sessionOptions.surface.setOption('permissionMode', sessionSafeMode)
        const updated = result.snapshot.find((entry) => entry.id === 'permissionMode')
        if (updated?.kind.type === 'select' && updated.kind.currentValue !== sessionSafeMode) {
          return false
        }
      }
      return true
    }
    void run()
      .then((narrowed) => {
        if (narrowed) {
          setOpen(false)
        }
      })
      .catch((error: unknown) => toast.error(botErrorMessage(error)))
      .finally(() => setSaving(false))
  }
  const openSettings = (): void => {
    setOpen(false)
    openBotPermissionsPanel(bot)
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-bot-external-full-access-pill=""
          className="pointer-events-auto ml-1.5 inline-flex h-5 shrink-0 items-center gap-1 rounded-full border border-status-warning-border bg-status-warning-background px-2 text-2xs font-medium text-status-warning-text transition-colors hover:bg-status-warning-border/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ShieldAlert className="size-3 shrink-0" aria-hidden />
          <span>
            {pendingSyncOnly
              ? t('bots.permissions.pendingSyncPill', 'Permission sync pending')
              : t('bots.permissions.externalFullAccessPill', 'External · Full access')}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" side="bottom" sideOffset={6} className="w-72">
        <div className="text-xs">
          <div className="flex items-start gap-2">
            <ShieldAlert className="mt-0.5 size-4 shrink-0 text-status-warning" aria-hidden />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="font-medium text-foreground">
                {pendingSyncOnly
                  ? t('bots.permissions.pendingSyncTitle', 'Some chats may still have Full access')
                  : t(
                      'bots.permissions.externalFullAccessTitle',
                      'External input with Full access'
                    )}
              </p>
              <p className="leading-relaxed text-muted-foreground">
                {pendingSyncOnly
                  ? t(
                      'bots.permissions.pendingSyncBody',
                      'Orca switched {{name}} to Ask for approval, but has not finished updating all of its Home chats and group seats yet. Retry to finish narrowing them.',
                      { name: bot.name }
                    )
                  : asksNoApprovals || !canSwitch
                    ? t(
                        'bots.permissions.externalFullAccessNoApprovalsBody',
                        '{{name}} handles external input and its agent has no approval modes, so it always runs in Full access.',
                        { name: bot.name }
                      )
                    : t(
                        'bots.permissions.externalFullAccessBody',
                        '{{name}} handles external input while running in Full access. Untrusted content could run commands or edit files without asking.',
                        { name: bot.name }
                      )}
              </p>
            </div>
          </div>
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            {canSwitch ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={saving}
                onClick={switchToSafeMode}
              >
                {pendingSyncOnly
                  ? t('bots.permissions.retrySync', 'Retry permission sync')
                  : t('bots.permissions.switchToAsk', 'Switch to Ask for approval')}
              </Button>
            ) : null}
            <Button type="button" variant="ghost" size="xs" onClick={openSettings}>
              {t('bots.permissions.openSettings', 'Permissions')}
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}

/** One-time banner across the top of a bot's page after Orca auto-downgraded it on external attach. */
export function BotAutoDowngradeBanner({
  bot,
  ...rest
}: { bot: Bot } & React.HTMLAttributes<HTMLDivElement>): React.JSX.Element | null {
  const t = useTranslate()
  const [dismissing, setDismissing] = useState(false)
  const notice = bot.externalReachAutoDowngradeNotice
  if (!notice || bot.shareViewer) {
    return null
  }
  const dismiss = (): void => {
    setDismissing(true)
    void updateBot(bot, { dismissExternalReachAutoDowngradeNotice: true })
      .catch((error: unknown) => toast.error(botErrorMessage(error)))
      .finally(() => setDismissing(false))
  }
  return (
    <div
      role="status"
      data-bot-auto-downgrade-banner=""
      {...rest}
      className="flex shrink-0 items-center gap-2.5 border-b border-border bg-muted/40 py-1.5 pr-2 pl-3 text-xs"
    >
      <ShieldCheck className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <p className="min-w-0 flex-1 text-foreground">
        {autoDowngradeNoticeText(notice.reason, bot.name, t)}
      </p>
      <Button
        type="button"
        variant="outline"
        size="xs"
        disabled={dismissing}
        onClick={() => openBotPermissionsPanel(bot)}
      >
        {t('bots.permissions.openSettings', 'Permissions')}
      </Button>
      <Button type="button" variant="ghost" size="xs" disabled={dismissing} onClick={dismiss}>
        {t('bots.permissions.dismissNotice', 'Dismiss')}
      </Button>
    </div>
  )
}

/** Inline notice & risky-pairing callout inside Bot Settings → Permissions. */
export function BotSettingsExternalPermissionNotices({
  bot,
  update
}: {
  bot: Bot
  update: Update
}): React.JSX.Element | null {
  const t = useTranslate()
  const controlsOff = useContext(SettingsControlsOffContext)
  const { isRisky, isExternalFullAccess, pendingPermissionSync, asksNoApprovals, safeMode } =
    useBotExternalReachRisk(bot)
  const pendingSyncOnly = pendingPermissionSync && !isExternalFullAccess
  const [busy, setBusy] = useState(false)
  const notice = bot.externalReachAutoDowngradeNotice
  if (!notice && !isRisky) {
    return null
  }
  const dismiss = (): void => {
    setBusy(true)
    void update({ dismissExternalReachAutoDowngradeNotice: true }).finally(() => setBusy(false))
  }
  const switchToSafeMode = (): void => {
    if (!safeMode) {
      return
    }
    setBusy(true)
    void update({ permissionMode: safeMode }).finally(() => setBusy(false))
  }
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {notice ? (
        <div
          role="status"
          data-bot-auto-downgrade-notice=""
          className="flex items-start gap-2.5 rounded-[10px] border border-border bg-muted/40 px-3 py-2.5 text-xs"
        >
          <ShieldCheck className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          <p className="min-w-0 flex-1 leading-relaxed text-foreground">
            {autoDowngradeNoticeText(notice.reason, bot.name, t)}
          </p>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={controlsOff || busy}
            onClick={dismiss}
          >
            {t('bots.permissions.dismissNotice', 'Dismiss')}
          </Button>
        </div>
      ) : null}
      {isRisky ? (
        <div
          role="status"
          data-bot-external-full-access-callout=""
          className="flex flex-col gap-2 rounded-[10px] border border-status-warning-border bg-status-warning-background px-3 py-2.5 text-xs"
        >
          <div className="flex items-start gap-2">
            <ShieldAlert className="mt-0.5 size-4 shrink-0 text-status-warning" aria-hidden />
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="font-medium text-foreground">
                {pendingSyncOnly
                  ? t('bots.permissions.pendingSyncTitle', 'Some chats may still have Full access')
                  : t(
                      'bots.permissions.externalFullAccessTitle',
                      'External input with Full access'
                    )}
              </p>
              <p className="leading-relaxed text-muted-foreground">
                {pendingSyncOnly
                  ? t(
                      'bots.permissions.pendingSyncBody',
                      'Orca switched {{name}} to Ask for approval, but has not finished updating all of its Home chats and group seats yet. Retry to finish narrowing them.',
                      { name: bot.name }
                    )
                  : asksNoApprovals
                    ? t(
                        'bots.permissions.externalFullAccessNoApprovalsBody',
                        '{{name}} handles external input and its agent has no approval modes, so it always runs in Full access.',
                        { name: bot.name }
                      )
                    : t(
                        'bots.permissions.externalFullAccessBody',
                        '{{name}} handles external input while running in Full access. Untrusted content could run commands or edit files without asking.',
                        { name: bot.name }
                      )}
              </p>
            </div>
          </div>
          {safeMode ? (
            <div className="pl-6">
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={controlsOff || busy}
                onClick={switchToSafeMode}
              >
                {pendingSyncOnly
                  ? t('bots.permissions.retrySync', 'Retry permission sync')
                  : t('bots.permissions.switchToAsk', 'Switch to Ask for approval')}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
