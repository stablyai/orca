import { runWithFinally } from '@/lib/run-with-finally'
import { useCallback, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { formatUiRelativeTimeFromDate } from '@/i18n/relative-time-format'
import { useMountedRef } from '@/hooks/useMountedRef'
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import {
  isConnectedRuntimeHostState,
  type RuntimeHostConnectionState
} from '#shared/remote-runtime/host-status/runtime-host-connection-state'
import type { RemoteRuntimeSharedConnectionDiagnostics } from '#shared/remote-runtime/control/remote-runtime-shared-control-types'
import type {
  RuntimeHostBlockedCopy,
  RuntimeHostBlockedRecovery
} from './remote-host-connection-status'

function runtimeStatusLabel(state: RuntimeHostConnectionState, t: Translate = translate): string {
  switch (state) {
    case 'connected':
      return t('auto.components.status.bar.SshStatusSegment.runtime_online', 'Connected')
    case 'runtime-unavailable':
      return t(
        'auto.components.status.bar.SshStatusSegment.runtime_unavailable_transport_up',
        'Orca unavailable'
      )
    case 'workspace-window-closed':
      return t(
        'auto.components.status.bar.SshStatusSegment.runtime_workspace_window_closed',
        'Workspace window closed'
      )
    case 'checking':
      return t('auto.components.status.bar.SshStatusSegment.runtime_checking', 'Checking')
    case 'reconnecting':
      return t('auto.components.status.bar.SshStatusSegment.runtime_reconnecting', 'Reconnecting')
    case 'disconnected':
      return t('auto.components.status.bar.SshStatusSegment.runtime_unavailable', 'Disconnected')
  }
}

function runtimeDotColor(state: RuntimeHostConnectionState): string {
  switch (state) {
    case 'connected':
      return 'bg-emerald-500'
    case 'workspace-window-closed':
    case 'checking':
    case 'reconnecting':
    case 'runtime-unavailable':
      return 'bg-yellow-500'
    case 'disconnected':
      return 'bg-muted-foreground/40'
  }
}

function runtimeStatusTone(state: RuntimeHostConnectionState): string {
  if (
    state === 'checking' ||
    state === 'reconnecting' ||
    state === 'workspace-window-closed' ||
    state === 'runtime-unavailable'
  ) {
    return 'text-status-warning-text'
  }
  return 'text-muted-foreground'
}

function runtimeActionLabel(
  state: RuntimeHostConnectionState,
  t: Translate = translate
): string | null {
  switch (state) {
    case 'connected':
    case 'workspace-window-closed':
    case 'runtime-unavailable':
      return t('auto.components.status.bar.SshStatusSegment.59b553e2aa', 'Disconnect')
    case 'disconnected':
      return t('auto.components.status.bar.SshStatusSegment.63f36455cc', 'Connect')
    case 'checking':
    case 'reconnecting':
      return null
  }
}

function runtimeFailureSummary(
  state: RuntimeHostConnectionState,
  t: Translate = translate
): string {
  switch (state) {
    case 'connected':
      return t(
        'auto.components.status.bar.RuntimeHostStatusRow.previous_connection_closed',
        'The previous connection closed'
      )
    case 'workspace-window-closed':
      return t(
        'auto.components.status.bar.RuntimeHostStatusRow.workspace_window_closed',
        'The workspace window is closed'
      )
    case 'runtime-unavailable':
      return t(
        'auto.components.status.bar.RuntimeHostStatusRow.runtime_unavailable',
        'SSH transport is connected, but the Orca runtime is unavailable'
      )
    case 'checking':
      return t(
        'auto.components.status.bar.RuntimeHostStatusRow.checking_host',
        'Orca is checking whether this host is reachable'
      )
    case 'reconnecting':
      return t(
        'auto.components.status.bar.RuntimeHostStatusRow.restoring_connection',
        'Orca is trying to restore the connection'
      )
    case 'disconnected':
      return t(
        'auto.components.status.bar.RuntimeHostStatusRow.host_unreachable',
        'Orca isn’t reachable on this host'
      )
  }
}

function runtimeFailureExplanation(
  state: RuntimeHostConnectionState,
  t: Translate = translate
): string | null {
  if (state === 'connected' || state === 'workspace-window-closed') {
    return null
  }
  if (state === 'runtime-unavailable') {
    return t(
      'auto.components.status.bar.RuntimeHostStatusRow.runtime_unavailable_explanation',
      'The remote host may still be running; only the Orca runtime connection is unavailable.'
    )
  }
  return t(
    'auto.components.status.bar.RuntimeHostStatusRow.contact_note',
    'The host may still be running; only the Orca connection is unavailable.'
  )
}

/** The row's action. Inside a menu trigger it can't be a button; the menu repeats it for the keyboard. */
function RuntimeHostActionControl({
  label,
  inMenuTrigger,
  onPointerEnter,
  onPointerLeave,
  onPress
}: {
  label: string
  inMenuTrigger: boolean
  onPointerEnter: () => void
  onPointerLeave: () => void
  onPress: () => void
}): React.JSX.Element {
  const handlers = {
    onPointerEnter,
    onPointerLeave,
    onPointerMove: (event: React.PointerEvent) => event.stopPropagation(),
    onPointerDown: (event: React.PointerEvent) => event.stopPropagation(),
    onClick: (event: React.MouseEvent) => {
      event.stopPropagation()
      onPress()
    }
  }
  return inMenuTrigger ? (
    <span
      aria-hidden="true"
      {...handlers}
      className="shrink-0 cursor-pointer rounded px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-accent/70 hover:text-foreground"
    >
      {label}
    </span>
  ) : (
    <button
      type="button"
      {...handlers}
      className="shrink-0 rounded px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-accent/70 hover:text-foreground"
    >
      {label}
    </button>
  )
}

function RuntimeHostFailureDetails({
  summary,
  explanation,
  rawDetail,
  diagnosticLabel
}: {
  summary: string
  explanation: string | null
  rawDetail: string | undefined
  diagnosticLabel: string
}): React.JSX.Element {
  return (
    <>
      <div className="px-1.5 pt-0.5 pb-1.5">
        <div className="text-[11px] font-semibold">{summary}</div>
        {explanation ? (
          <div className="mt-1 text-[11px] leading-4 text-muted-foreground">{explanation}</div>
        ) : null}
      </div>
      {rawDetail ? (
        <div className="mx-1 mb-1.5 max-h-24 overflow-y-auto scrollbar-sleek whitespace-pre-wrap break-words rounded-md bg-muted px-2 py-1.5 font-mono text-[10px] leading-4 text-muted-foreground [overflow-wrap:anywhere]">
          {rawDetail}
        </div>
      ) : null}
      {diagnosticLabel ? (
        <div className="px-1.5 pb-1.5 text-[10px] text-muted-foreground">{diagnosticLabel}</div>
      ) : null}
    </>
  )
}

export function RuntimeHostStatusRow({
  label,
  state,
  detail,
  diagnostics,
  blocked,
  onConnect,
  onDisconnect,
  onRecover
}: {
  label: string
  state: RuntimeHostConnectionState
  detail?: string
  diagnostics?: RemoteRuntimeSharedConnectionDiagnostics | null
  /** Set when the host refused this client; its copy replaces the transport state. */
  blocked?: (RuntimeHostBlockedCopy & { recovery: RuntimeHostBlockedRecovery | null }) | null
  onConnect?: () => Promise<void>
  onDisconnect?: () => Promise<void>
  onRecover?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const [busy, setBusy] = useState(false)
  const [submenuOpen, setSubmenuOpen] = useState(false)
  const actionPointerActiveRef = useRef(false)
  const mountedRef = useMountedRef()
  // Why: reconnecting a refused pairing is futile; only its recovery (a new pairing) gets back in.
  const repairs = Boolean(blocked?.recovery && onRecover)
  const actionLabel = repairs
    ? blocked?.recovery === 'open-settings'
      ? t('auto.components.status.bar.RuntimeHostStatusRow.open_settings', 'Open settings…')
      : t('auto.components.status.bar.RuntimeHostStatusRow.repair', 'Re-pair…')
    : blocked?.recovery
      ? null
      : runtimeActionLabel(state, t)
  const transportAction = isConnectedRuntimeHostState(state) ? onDisconnect : onConnect
  const action = repairs ? onRecover : transportAction
  const hasSubmenu = Boolean(detail || blocked)

  const handleAction = useCallback(async () => {
    if (repairs) {
      onRecover?.()
      return
    }
    if (!transportAction) {
      return
    }
    setBusy(true)
    await runWithFinally(
      async () => {
        await transportAction()
      },
      () => {
        if (mountedRef.current) {
          setBusy(false)
        }
      }
    )
  }, [mountedRef, onRecover, repairs, transportAction])

  const lastConnectedLabel = diagnostics?.lastConnectedAt
    ? t(
        'auto.components.status.bar.RuntimeHostStatusRow.last_connected',
        'Last connected {{value0}}',
        {
          value0: formatUiRelativeTimeFromDate(
            new Date(diagnostics.lastConnectedAt).toISOString(),
            undefined,
            intlLocale
          )
        }
      )
    : null
  const reconnectAttemptLabel =
    diagnostics && state === 'reconnecting'
      ? t(
          'auto.components.status.bar.RuntimeHostStatusRow.reconnect_attempt',
          'Attempt {{value0}}',
          { value0: String(diagnostics.reconnectAttempt + 1) }
        )
      : null
  const diagnosticLabel = [lastConnectedLabel, reconnectAttemptLabel].filter(Boolean).join(' · ')
  const rawDetail = diagnostics?.lastError ?? diagnostics?.lastClose?.reason ?? detail
  const failureSummary = blocked?.summary ?? runtimeFailureSummary(state, t)
  const failureExplanation = blocked ? blocked.explanation : runtimeFailureExplanation(state, t)
  const dotColor = blocked ? 'bg-destructive' : runtimeDotColor(state)
  const statusTone = blocked ? 'text-destructive' : runtimeStatusTone(state)
  const showSpinner = !blocked && (state === 'checking' || state === 'reconnecting')

  const rowDetails = (
    <>
      <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${dotColor}`} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[12px] font-medium">{label}</div>
        <div className="flex min-w-0 items-center gap-1.5 text-[10px] text-muted-foreground">
          <span className="shrink-0">
            {t('auto.components.status.bar.SshStatusSegment.remote_server', 'Remote Server')}
          </span>
          <span aria-hidden="true">·</span>
          <span className={`inline-flex min-w-0 items-center gap-1 ${statusTone}`}>
            {showSpinner ? <Loader2 className="size-2.5 shrink-0 animate-spin" /> : null}
            <span className="truncate">{blocked?.label ?? runtimeStatusLabel(state, t)}</span>
          </span>
        </div>
      </div>
    </>
  )

  const actionButton = busy ? (
    <Loader2 className="size-3 shrink-0 animate-spin text-muted-foreground" />
  ) : actionLabel && action ? (
    <RuntimeHostActionControl
      label={actionLabel}
      inMenuTrigger={hasSubmenu}
      onPointerEnter={() => {
        actionPointerActiveRef.current = true
        setSubmenuOpen(false)
      }}
      onPointerLeave={() => {
        actionPointerActiveRef.current = false
      }}
      onPress={() => void handleAction()}
    />
  ) : null

  if (!hasSubmenu) {
    return (
      <div className="flex items-center gap-2.5 px-2 py-1.5">
        {rowDetails}
        {actionButton}
      </div>
    )
  }

  return (
    <DropdownMenuSub
      open={submenuOpen}
      onOpenChange={(open) => {
        if (!open || !actionPointerActiveRef.current) {
          setSubmenuOpen(open)
        }
      }}
    >
      <DropdownMenuSubTrigger className="gap-2.5 px-2 py-1.5" hideChevron>
        {rowDetails}
        {actionButton}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-[min(18rem,calc(100vw-1rem))] p-1.5">
        <RuntimeHostFailureDetails
          summary={failureSummary}
          explanation={failureExplanation}
          rawDetail={rawDetail}
          diagnosticLabel={diagnosticLabel}
        />
        {actionLabel && action ? (
          <DropdownMenuItem
            disabled={busy}
            onSelect={(event) => {
              event.preventDefault()
              void handleAction()
            }}
          >
            {busy ? <Loader2 className="size-3 animate-spin" /> : null}
            {actionLabel}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
