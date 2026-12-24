import { useCallback, useRef, useState } from 'react'
import { Check, Eye, EyeOff, Loader2, MoreHorizontal, Pencil, PlugZap, Trash2 } from 'lucide-react'
import type {
  SshConnectionState,
  SshConnectionStatus,
  SshTarget
} from '../../../../../../shared/remote-runtime/ssh/ssh-types'
import { Badge } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import { Checkbox } from '../../../ui/checkbox'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '../../../ui/dropdown-menu'
import { TruncatedSidebarLabel } from '../../../ui/truncated-sidebar-label'
import { isConnectingSshStatus } from '../../../../ssh/ssh-connection-recoverability'
import type { SshTargetBusyAction } from './ssh-target-action-state'
import { sshIdentityFileName } from './ssh-target-list-model'
import { isManagedServerSshHost } from './SshManagedHostRemoveDialog'
import {
  SshTargetServerDialogs,
  SshTargetServerMenuItems,
  SshTargetServerStatusLine,
  type SshTargetServerDialog
} from '../server-actions/SshTargetServerStatus'
import { useStatusAnnouncement } from '@/hooks/use-status-announcement'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

export const STATUS_LABELS: Record<SshConnectionStatus, string> = {
  get disconnected() {
    return translate('settings.ssh.status.disconnected', 'Disconnected')
  },
  get connecting() {
    return translate('settings.ssh.status.connecting', 'Connecting…')
  },
  get 'auth-failed'() {
    return translate('settings.ssh.status.auth-failed', 'Auth failed')
  },
  get 'deploying-relay'() {
    return translate('settings.ssh.status.deploying-relay', 'Deploying relay…')
  },
  get connected() {
    return translate('settings.ssh.status.connected', 'Connected')
  },
  get reconnecting() {
    return translate('settings.ssh.status.reconnecting', 'Reconnecting…')
  },
  get 'reconnection-failed'() {
    return translate('settings.ssh.status.reconnection-failed', 'Reconnection failed')
  },
  get error() {
    return translate('auto.components.settings.SshTargetCard.18968ede9e', 'Error')
  }
}

export function statusColor(status: SshConnectionStatus): string {
  switch (status) {
    case 'connected':
      return 'bg-status-success'
    case 'connecting':
    case 'deploying-relay':
    case 'reconnecting':
      return 'bg-status-warning'
    case 'auth-failed':
    case 'reconnection-failed':
    case 'error':
      return 'bg-destructive'
    case 'disconnected':
      return 'bg-muted-foreground/40'
  }
}

type SshTargetCardProps = {
  target: SshTarget
  state: SshConnectionState | undefined
  testing: boolean
  busyAction?: SshTargetBusyAction
  selected?: boolean
  isHidden?: boolean
  onSelectClick?: (targetId: string, shiftKey: boolean) => void
  onConnect: (targetId: string) => void | Promise<void>
  onDisconnect: (targetId: string) => void | Promise<void>
  onTest: (targetId: string) => Promise<boolean>
  onEdit: (target: SshTarget) => void
  onRemove: (targetId: string) => void
  onToggleHidden?: (target: SshTarget, hidden: boolean) => void
  onServerChanged?: () => void
}

export function SshTargetCard({
  target,
  state,
  testing,
  busyAction,
  selected = false,
  isHidden = false,
  onSelectClick,
  onConnect,
  onDisconnect,
  onTest,
  onEdit,
  onRemove,
  onToggleHidden,
  onServerChanged
}: SshTargetCardProps): React.JSX.Element {
  const t = useTranslate()
  const { announce, message, statusRegion, clear } = useStatusAnnouncement(3500)
  const status: SshConnectionStatus = state?.status ?? 'disconnected'
  const [actionInFlight, setActionInFlight] = useState<'connect' | 'disconnect' | null>(null)
  const [serverDialog, setServerDialog] = useState<SshTargetServerDialog | null>(null)
  const hasActionInFlight = actionInFlight !== null || busyAction !== undefined
  const removeInFlight = busyAction === 'remove'
  const mountedRef = useRef(true)
  const endpoint = target.username
    ? `${target.username}@${target.host}:${target.port}`
    : `${target.host}:${target.port}`
  const keyName = sshIdentityFileName(target.identityFile)
  const servedByOrcaServer =
    isManagedServerSshHost(target) || state?.managedServer?.kind === 'managed'

  const handleCardRef = useCallback((node: HTMLDivElement | null): void => {
    // Root attachment guards async completions after card removal without a passive effect.
    mountedRef.current = node !== null
  }, [])

  const clearActionInFlight = (): void => {
    if (mountedRef.current) {
      setActionInFlight(null)
    }
  }

  const handleConnect = (): void => {
    if (actionInFlight) {
      return
    }
    setActionInFlight('connect')
    void Promise.resolve(onConnect(target.id)).finally(clearActionInFlight)
  }

  const handleDisconnect = (): void => {
    if (actionInFlight) {
      return
    }
    setActionInFlight('disconnect')
    void Promise.resolve(onDisconnect(target.id)).finally(clearActionInFlight)
  }

  const renderStatus = (): React.JSX.Element | null => {
    if (removeInFlight || testing) {
      return (
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Loader2 className="size-3 animate-spin" />
          {removeInFlight
            ? t('auto.components.settings.SshTargetCard.removing', 'Removing…')
            : t('auto.components.settings.SshTargetCard.testing', 'Testing…')}
        </span>
      )
    }
    // Disconnected is the resting state of every saved host, so it stays unlabeled.
    if (status === 'disconnected') {
      return null
    }
    return (
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <span className={cn('size-1.5 shrink-0 rounded-full', statusColor(status))} />
        {STATUS_LABELS[status]}
      </span>
    )
  }

  const renderPrimaryAction = (): React.JSX.Element => {
    if (isHidden && onToggleHidden) {
      return (
        <Button
          variant="outline"
          size="xs"
          onClick={() => onToggleHidden(target, false)}
          disabled={hasActionInFlight}
        >
          {t('settings.remoteHosts.showHost', 'Show host')}
        </Button>
      )
    }
    if (status === 'connected') {
      return (
        <Button variant="ghost" size="xs" onClick={handleDisconnect} disabled={hasActionInFlight}>
          {t('auto.components.settings.SshTargetCard.4c86f30877', 'Disconnect')}
        </Button>
      )
    }
    if (isConnectingSshStatus(status)) {
      return (
        <Button variant="ghost" size="xs" disabled>
          {t('auto.components.settings.SshTargetCard.1810b51482', 'Connecting')}
        </Button>
      )
    }
    const button = (
      <Button variant="ghost" size="xs" onClick={handleConnect} disabled={hasActionInFlight}>
        {actionInFlight === 'connect' ? <Loader2 className="size-3 animate-spin" /> : null}
        {t('auto.components.settings.SshTargetCard.ec6543cee9', 'Connect')}
      </Button>
    )
    if (status !== 'disconnected' || actionInFlight === 'connect') {
      return button
    }
    // Reveal repetitive Connect labels on hover/focus while retaining width to avoid shifts.
    return (
      <span className="opacity-0 transition-opacity group-hover/row:opacity-100 @max-md/host:opacity-100 any-pointer-coarse:opacity-100 [[class~='group/row']:has(:focus-visible)_&]:opacity-100">
        {button}
      </span>
    )
  }

  return (
    <div
      ref={handleCardRef}
      data-ssh-target-card=""
      data-ssh-target-label={target.label}
      data-selected={selected ? 'true' : undefined}
      className="group/row @container/host flex flex-wrap items-start gap-x-3 gap-y-1.5 px-3 py-2 transition-colors hover:bg-accent/40 data-[selected=true]:bg-accent/60 has-[[data-slot=checkbox]:focus-visible]:ring-2 has-[[data-slot=checkbox]:focus-visible]:ring-ring/60 has-[[data-slot=checkbox]:focus-visible]:ring-inset"
    >
      {onSelectClick ? (
        <Checkbox
          className="mt-0.5"
          checked={selected}
          aria-label={t('auto.components.settings.SshTargetCard.select', 'Select {{label}}', {
            label: target.label
          })}
          onClick={(event) => {
            // Selection owns modifier-aware state; suppress Radix’s modifier-blind click toggle.
            event.preventDefault()
            onSelectClick(target.id, event.shiftKey)
          }}
        />
      ) : null}

      <div className="min-w-0 grow basis-52">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="min-w-0 max-w-full text-sm font-medium">
            <TruncatedSidebarLabel text={target.label} tooltipSide="top" tooltipSideOffset={4} />
          </span>
          {isHidden ? (
            <Badge variant="hostContext" className="self-center">
              {t('settings.remoteHosts.hiddenChip', 'Hidden')}
            </Badge>
          ) : null}
          {servedByOrcaServer ? (
            <Badge variant="hostContext" className="self-center">
              {t('auto.components.settings.SshTargetCard.orcaServer', 'Orca server')}
            </Badge>
          ) : null}
          {/* Keep the separator outside monospace spans so its width stays compact. */}
          <span className="min-w-0 text-xs text-muted-foreground wrap-anywhere">
            <span className="font-mono">{endpoint}</span>
            {keyName ? (
              <>
                {' '}
                <span className="px-0.5">·</span> <span className="font-mono">{keyName}</span>
              </>
            ) : null}
          </span>
        </div>
        {/* Wrap host-key errors so the trailing recovery command remains reachable. */}
        {/* An unserved host's status line below says why, translated; this is its English twin. */}
        {state?.error && state.managedServer?.kind !== 'relay' ? (
          <p className="mt-0.5 text-xs text-destructive [overflow-wrap:anywhere]">{state.error}</p>
        ) : null}
        <SshTargetServerStatusLine target={target} state={state} onOpenDialog={setServerDialog} />
      </div>

      <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-2">
        {statusRegion}
        {message && !testing && !hasActionInFlight ? (
          <span
            aria-hidden="true"
            className="flex items-center gap-1.5 text-xs text-status-success"
          >
            <Check className="size-3.5" />
            {message}
          </span>
        ) : null}
        {renderStatus()}
        {renderPrimaryAction()}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              disabled={removeInFlight}
              aria-label={t(
                'auto.components.settings.SshTargetCard.moreActions',
                'More actions for {{label}}',
                { label: target.label }
              )}
            >
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-44">
            <DropdownMenuItem
              disabled={
                testing ||
                hasActionInFlight ||
                status === 'connected' ||
                isConnectingSshStatus(status)
              }
              onSelect={async () => {
                clear()
                if (await onTest(target.id)) {
                  announce(
                    t('auto.components.settings.SshPane.81d08bcddf', 'Connection successful')
                  )
                }
              }}
            >
              <PlugZap />
              {t('auto.components.settings.SshTargetCard.testConnection', 'Test connection')}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={hasActionInFlight} onSelect={() => onEdit(target)}>
              <Pencil />
              {t('auto.components.settings.SshTargetCard.edit', 'Edit…')}
            </DropdownMenuItem>
            {onToggleHidden ? (
              <DropdownMenuItem
                disabled={hasActionInFlight}
                onSelect={() => onToggleHidden(target, !isHidden)}
              >
                {isHidden ? <Eye /> : <EyeOff />}
                {isHidden
                  ? t('settings.remoteHosts.showHost', 'Show host')
                  : t('settings.remoteHosts.hideHost', 'Hide host')}
              </DropdownMenuItem>
            ) : null}
            <SshTargetServerMenuItems
              target={target}
              state={state}
              onOpenDialog={setServerDialog}
            />
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              disabled={hasActionInFlight}
              onSelect={() => onRemove(target.id)}
            >
              <Trash2 />
              {t('auto.components.settings.SshTargetCard.remove', 'Remove…')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <SshTargetServerDialogs
        target={target}
        state={state}
        dialog={serverDialog}
        onDialogChange={setServerDialog}
        onChanged={() => onServerChanged?.()}
      />
    </div>
  )
}
