import React, { useRef, useState } from 'react'
import { FolderOpen } from 'lucide-react'
import { HostListOverflowNote } from '@/components/host-picker/HostListOverflowNote'
import { HostListSearchField } from '@/components/host-picker/HostListSearchField'
import { HostRowIcon } from '@/components/host-picker/host-row-icon'
import { useBoundedHostRows } from '@/components/host-picker/use-bounded-host-rows'
import { connectRunTargetHost } from '@/components/new-workspace/composer/connect-run-target-host'
import { returnFocusFromBody } from '@/components/languages/focus-return'
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator
} from '@/components/ui/dropdown-menu'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import type { ProjectHostSetupOption } from '@/lib/workspace/creation/project-host-setup-options'
import {
  type ExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { openStandaloneTerminal, openTerminalInPickedLocalFolder } from './open-standalone-terminal'
import { useStandaloneTerminalHosts } from './use-standalone-terminal-hosts'

const PRIORITY_HOST_IDS: ReadonlySet<ExecutionHostId> = new Set([LOCAL_EXECUTION_HOST_ID])

function HostItem({
  host,
  onOpening
}: {
  host: ProjectHostSetupOption
  onOpening: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [connecting, setConnecting] = useState(false)
  const ready = host.kind === 'ready'
  const canConnect = !ready && host.connectAction !== undefined
  return (
    <DropdownMenuItem
      disabled={!ready && !canConnect}
      title={ready ? undefined : host.detail}
      onSelect={(event) => {
        if (ready) {
          onOpening()
          void openStandaloneTerminal(host.hostId)
          return
        }
        // The menu stays, so the row can open a terminal once its host answers.
        event.preventDefault()
        if (!connecting) {
          setConnecting(true)
          void connectRunTargetHost(host).finally(() => setConnecting(false))
        }
      }}
    >
      {connecting ? (
        <LoadingSpinner className="size-4" />
      ) : (
        <HostRowIcon hostId={host.hostId} className="text-muted-foreground" />
      )}
      <span className="min-w-0 flex-1 truncate">{host.label}</span>
      <span className="max-w-[55%] shrink-0 truncate text-xs text-muted-foreground">
        {ready
          ? '~'
          : connecting
            ? t('auto.components.NewWorkspaceComposerCard.connectingHost', 'Connecting…')
            : canConnect
              ? t('auto.components.NewWorkspaceComposerCard.connectHost', 'Connect')
              : host.detail}
      </span>
    </DropdownMenuItem>
  )
}

export function OpenTerminalMenuContent({
  openerRef,
  onChooseFolder
}: {
  openerRef: React.RefObject<HTMLButtonElement | null>
  onChooseFolder: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const options = useStandaloneTerminalHosts()
  const rows = useBoundedHostRows(options, PRIORITY_HOST_IDS)
  // Radix refocuses the trigger after closing, which would take focus from the terminal or dialog.
  const yieldCloseFocusRef = useRef(false)
  const yieldFocus = (): void => {
    yieldCloseFocusRef.current = true
  }
  const chooseFolder = (): void => {
    const hasOtherHost = options.some(
      (host) =>
        host.hostId !== LOCAL_EXECUTION_HOST_ID && (host.kind === 'ready' || host.connectAction)
    )
    yieldFocus()
    if (hasOtherHost) {
      onChooseFolder()
    } else {
      void openTerminalInPickedLocalFolder({
        onCancel: () => returnFocusFromBody(openerRef.current)
      })
    }
  }

  return (
    <DropdownMenuContent
      side="bottom"
      align="start"
      sideOffset={6}
      collisionPadding={8}
      className="w-60 max-w-[calc(100vw-16px)]"
      data-workspace-board-preserve-open=""
      onCloseAutoFocus={(event) => {
        if (yieldCloseFocusRef.current) {
          event.preventDefault()
        }
      }}
    >
      <div className="flex min-h-[26px] items-center py-0.5 pr-1 pl-2.5">
        <span className="text-2xs font-semibold text-muted-foreground select-none">
          {t('standaloneTerminal.open', 'Open terminal')}
        </span>
      </div>
      {rows.searchable ? (
        <HostListSearchField value={rows.query} onChange={rows.setQuery} inMenu />
      ) : null}
      {rows.shown.map((row) => (
        <HostItem key={row.hostId} host={row} onOpening={yieldFocus} />
      ))}
      <HostListOverflowNote hiddenCount={rows.hiddenCount} />
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={chooseFolder}>
        <FolderOpen />
        <span className="truncate">{t('standaloneTerminal.chooseFolder', 'Choose folder…')}</span>
      </DropdownMenuItem>
    </DropdownMenuContent>
  )
}
