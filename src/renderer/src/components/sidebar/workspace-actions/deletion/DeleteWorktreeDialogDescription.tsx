import { useMemo } from 'react'
import { Trans } from 'react-i18next'
import { DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { LinuxPenguinIcon } from '@/components/icons/LinuxPenguinIcon'
import { HostNameBadge } from '@/components/settings/host-scope/SettingsHostBadge'
import { selectWslHostDistro } from '@/components/wsl-host-mark/WslHostMark'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Worktree } from '#shared/worktree/types'
import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { relayedWslDistroOf } from '#shared/remote-runtime/relay/relayed-wsl-hosts'
import { i18n } from '@/i18n/i18n'

/** Question title, the computer's badge for remote workspaces, then the one consequence line. */
export function DeleteWorktreeDialogHeading({
  title,
  worktree,
  hostLabelById,
  mainWorktreeBlocker,
  description,
  targetClassName,
  targetName
}: {
  title: string
  worktree: Worktree | null
  hostLabelById: ReadonlyMap<ExecutionHostId, string>
  /** The main worktree can't be deleted; this replaces the consequence line. */
  mainWorktreeBlocker: string | null
  /** Translated sentence from delete-worktree-dialog-copy with <target> / <descendants> tags. */
  description: string
  targetClassName: string
  targetName: string | undefined
}): React.JSX.Element {
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const hostId = worktree?.hostId
  const isPairedWsl = useMemo(
    () => selectWslHostDistro({ runtimeEnvironments }, hostId) !== null,
    [runtimeEnvironments, hostId]
  )
  // A relayed host's id names its distro before its machine lists it.
  const isWsl = isPairedWsl || relayedWslDistroOf(hostId) !== null
  const host = parseExecutionHostId(hostId)
  const remoteHostLabel = host && host.kind !== 'local' ? hostLabelById.get(host.id) : undefined
  return (
    <DialogHeader>
      <DialogTitle title={title}>
        <span className="block min-w-0 truncate">{title}</span>
      </DialogTitle>
      <DialogDescription>
        {remoteHostLabel ? (
          <span className="flex pt-1 pb-2">
            <HostNameBadge
              name={remoteHostLabel}
              icon={isWsl ? LinuxPenguinIcon : undefined}
              whole
            />
          </span>
        ) : null}
        {mainWorktreeBlocker ?? (
          <Trans
            i18n={i18n}
            defaults={description}
            components={{
              target: <span className={targetClassName}>{targetName}</span>,
              descendants: <span className="font-medium text-foreground" />
            }}
          />
        )}
      </DialogDescription>
    </DialogHeader>
  )
}
