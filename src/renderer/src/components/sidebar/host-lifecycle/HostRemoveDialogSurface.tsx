import React, { useMemo, useRef, useState } from 'react'
import { ChevronDown, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/class-names'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { SwitchIndicator } from '@/components/ui/switch'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import {
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { RemovalUnsavedFilesNotice } from '../workspace-actions/deletion/RemovalUnsavedFilesNotice'
import { confirmUnsavedDiscard } from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import { projectRemovalTargets } from '../workspace-actions/deletion/removal-unsaved-files'
import { RemovedHostTextsNotice } from './RemovedHostTextsNotice'
import { clearHostRename } from './host-rename-remove'
import type { HostRemovalTarget } from './host-rename-remove'
import { SshHostAutomationsNotice } from './SshHostAutomationsNotice'
import { resolveSshHostRemoval } from './ssh-host-remove-resolution'
import { clearSshHostWorkspaces } from './ssh-host-remove-workspaces'
import { removeSshHostAndWorkspaces } from './ssh-host-removal'
import { removeWslHost } from './wsl-host-removal'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { runWithFinally } from '@/lib/run-with-finally'

export type HostRemoveDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  hostId: ExecutionHostId
  label: string
  /** `wsl`: a WSL host, removed in place (Settings → Orca servers → WSL hosts). */
  target: NonNullable<HostRemovalTarget> | { kind: 'wsl'; environmentId: string }
  /** Opened from a menu item there is no dialog trigger to refocus; the caller names one. */
  onCloseAutoFocus?: (event: Event) => void
  /** False hides "Also remove these workspaces" for callers with a potentially stale host view. */
  allowWorkspaceCleanup?: boolean
}

export function HostRemoveDialog(props: HostRemoveDialogProps): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  // Bumped by every close (Escape, backdrop, Cancel), so a removal waiting on main's check is
  // dropped synchronously, without waiting on React state.
  const attemptRef = useRef(0)
  const onOpenChange = (open: boolean): void => {
    if (!open) {
      attemptRef.current += 1
    }
    props.onOpenChange(open)
  }
  return (
    <Dialog open={props.open} onOpenChange={onOpenChange}>
      <DialogContent
        surface="security"
        className="sm:max-w-md"
        onCloseAutoFocus={props.onCloseAutoFocus}
      >
        <HostRemoveDialogBody
          {...props}
          onOpenChange={onOpenChange}
          busy={busy}
          setBusy={setBusy}
          attemptRef={attemptRef}
        />
      </DialogContent>
    </Dialog>
  )
}

// Radix unmounts the body after its exit animation, releasing catalog subscriptions and snapshots.
function HostRemoveDialogBody({
  open,
  onOpenChange,
  hostId,
  label,
  target,
  allowWorkspaceCleanup = true,
  busy,
  setBusy,
  attemptRef
}: HostRemoveDialogProps & {
  busy: boolean
  setBusy: (busy: boolean) => void
  attemptRef: React.MutableRefObject<number>
}): React.JSX.Element {
  const t = useTranslate()
  // Keep workspaces by default; destructive remote removal requires explicit Advanced opt-in.
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [deleteWorkspaces, setDeleteWorkspaces] = useState(false)
  const mountedRef = useMountedRef()

  const repos = useAppStoreKey('repos')
  const worktreesByRepo = useAppStore(selectWorktreesByRepo)
  const detectedWorktreesByRepo = useAppStore(selectDetectedWorktreesByRepo)

  const sshResolution = useMemo(() => {
    if (target.kind !== 'ssh' || !worktreesByRepo) {
      return null
    }
    return resolveSshHostRemoval({
      targetId: target.targetId,
      repos,
      worktrees: getIndexedAllWorktrees(worktreesByRepo)
    })
  }, [target, repos, worktreesByRepo])

  const unsavedTargets = useMemo(() => {
    if (!sshResolution || !deleteWorkspaces || !worktreesByRepo || !detectedWorktreesByRepo) {
      return []
    }
    const hostId = toSshExecutionHostId(sshResolution.targetId)
    return [
      ...sshResolution.workspaceWorktreeIds.map((id) => ({ id, hostId })),
      ...projectRemovalTargets(
        { worktreesByRepo, detectedWorktreesByRepo },
        sshResolution.hostRepoIds.map((repoId) => ({ repoId, hostId }))
      )
    ]
  }, [deleteWorkspaces, detectedWorktreesByRepo, sshResolution, worktreesByRepo])

  // An SSH host's texts go only with its workspaces; a paired server is removed in Settings.
  const textsLostWithHost =
    target.kind === 'wsl'
      ? toRuntimeExecutionHostId(target.environmentId)
      : sshResolution && allowWorkspaceCleanup && deleteWorkspaces
        ? toSshExecutionHostId(sshResolution.targetId)
        : null

  const workspaceCount = sshResolution?.workspaceCount ?? 0
  const hasWorkspaces = workspaceCount > 0

  // Drop orphaned label overrides so reused host IDs cannot inherit stale names.
  const dropOverridesForHost = (): void => {
    const state = useAppStore.getState()
    void state.updateSettings({
      hostSettingOverrides: clearHostRename(state.settings, hostId)
    })
  }

  // Reuse server Settings’ active-host switching and error handling through a preselected deep link.
  const handleRemoveRuntime = (environmentId: string): void => {
    const state = useAppStore.getState()
    state.openSettingsTarget({ pane: 'servers', repoId: null, sectionId: environmentId })
    state.openSettingsPage()
    onOpenChange(false)
  }

  const runSshRemoval = async (): Promise<void> => {
    if (busy || target.kind === 'runtime') {
      return
    }
    setBusy(true)
    attemptRef.current += 1
    const attempt = attemptRef.current
    // Closed, reopened or unmounted (Settings) since this attempt started: its outcome is stale.
    const isStale = (): boolean => attemptRef.current !== attempt || !mountedRef.current
    await runWithFinally(
      async () => {
        try {
          let told = false
          if (target.kind === 'wsl') {
            const removal = await removeWslHost(target.environmentId)
            told = removal.told
            if (!removal.kept) {
              dropOverridesForHost()
            }
          } else {
            const confirmedDiscards = confirmUnsavedDiscard(useAppStore.getState, unsavedTargets)
            // Main refuses a managed server's host before any workspace is forgotten, and on
            // success clears the target's live state and rename.
            const result = await removeSshHostAndWorkspaces({
              targetId: target.targetId,
              clearWorkspaces:
                allowWorkspaceCleanup && deleteWorkspaces && sshResolution
                  ? () => clearSshHostWorkspaces(sshResolution, confirmedDiscards)
                  : null,
              isCancelled: isStale,
              api: window.api.ssh
            })
            if ('cancelled' in result) {
              return
            }
            if (!result.removed) {
              toast.error(
                t(
                  'auto.components.sidebar.HostRemoveDialog.workspacesFailed',
                  'Could not remove {{count}} of this host’s workspaces. The host was kept so you can retry.',
                  { count: result.failedIds.length }
                ),
                { description: result.cleanupError }
              )
              return
            }
          }
          if (mountedRef.current) {
            onOpenChange(false)
          }
          if (!told) {
            toast.success(
              t('auto.components.sidebar.HostRemoveDialog.1a2b3c4d5e', 'Removed {{value0}}', {
                value0: label
              })
            )
          }
        } catch (err) {
          toast.error(
            readIpcErrorDetail(err) ??
              t('auto.components.sidebar.HostRemoveDialog.2b3c4d5e6f', 'Failed to remove host')
          )
        }
      },
      () => setBusy(false)
    )
  }

  const description =
    target.kind === 'wsl'
      ? t(
          'auto.components.sidebar.HostRemoveDialog.wslHostEndsTerminalsUnlessShared',
          'Removes {{value0}} from Orca. Unless another Orca that’s open on this computer is using it, this also ends its open terminals and stops Orca’s server in that distro. Files in the distro are untouched.',
          { value0: label }
        )
      : target.kind === 'runtime'
        ? t(
            'auto.components.sidebar.HostRemoveDialog.4d5e6f7a8b',
            'This opens the Orca servers settings where you can remove this server.'
          )
        : hasWorkspaces
          ? t(
              'auto.components.sidebar.HostRemoveDialog.hostKeepsWorkspaces',
              'Removes {{host}} and its credentials from this computer. Its {{count}} workspaces stay in Orca — remote files are not touched.',
              {
                host: label,
                count: workspaceCount,
                defaultValue_one:
                  'Removes {{host}} and its credentials from this computer. Its {{count}} workspace stays in Orca — remote files are not touched.'
              }
            )
          : t(
              'auto.components.sidebar.HostRemoveDialog.5e6f7a8b9c',
              'This removes the saved SSH host and its credentials from this computer. Remote files are not deleted.'
            )

  const deleteOptionLabel = t(
    'auto.components.sidebar.HostRemoveDialog.alsoRemoveWorkspaces',
    'Also remove these {{count}} workspaces from Orca',
    { count: workspaceCount, defaultValue_one: 'Also remove this workspace from Orca' }
  )

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {t('auto.components.sidebar.HostRemoveDialog.3c4d5e6f7a', 'Remove {{value0}}?', {
            value0: label
          })}
        </DialogTitle>
        <DialogDescription>
          {description}
          {target.kind === 'wsl'
            ? ` ${t('auto.components.sidebar.HostRemoveDialog.wslHostEndsRunningChats', 'Running chats end with the server. If a chat has to be closed first, Orca ends nothing and tells you. Chat history stays in the distro; add it again to see its chats.')}`
            : null}
        </DialogDescription>
      </DialogHeader>

      {target.kind === 'ssh' ? <SshHostAutomationsNotice targetIds={[target.targetId]} /> : null}

      {target.kind === 'ssh' && hasWorkspaces && allowWorkspaceCleanup ? (
        <div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setAdvancedOpen((v) => !v)}
            aria-expanded={advancedOpen}
            className="-ml-2 text-xs"
          >
            {t('auto.components.sidebar.HostRemoveDialog.advanced', 'Advanced')}
            <ChevronDown
              className={cn('size-4 transition-transform', advancedOpen && 'rotate-180')}
            />
          </Button>
          <div
            className={cn(
              'grid overflow-hidden transition-[grid-template-rows] duration-200 ease-out',
              advancedOpen ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'
            )}
            aria-hidden={!advancedOpen}
            inert={!advancedOpen}
          >
            <div className="min-h-0">
              <div className="flex items-start gap-3 px-1 pt-1">
                <button
                  type="button"
                  role="switch"
                  aria-label={deleteOptionLabel}
                  aria-checked={deleteWorkspaces}
                  onClick={() => setDeleteWorkspaces((v) => !v)}
                  className="group mt-0.5 flex shrink-0 cursor-pointer items-center rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                >
                  <SwitchIndicator checked={deleteWorkspaces} />
                </button>
                <span className="min-w-0 flex-1 text-xs leading-snug">
                  <span className="font-medium text-foreground">{deleteOptionLabel}</span>
                  <span className="mt-0.5 block text-muted-foreground">
                    {t(
                      'auto.components.sidebar.HostRemoveDialog.alsoForgetLocalHint',
                      'Clears them from Orca only. Remote files, worktrees, and branches are left untouched.'
                    )}
                  </span>
                </span>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      <RemovalUnsavedFilesNotice targets={unsavedTargets} enabled={open} />
      <RemovedHostTextsNotice hostId={textsLostWithHost} />

      <DialogFooter className="gap-2 sm:gap-2">
        <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
          {t('auto.components.sidebar.HostRemoveDialog.6f7a8b9c0d', 'Cancel')}
        </Button>
        {target.kind === 'runtime' ? (
          <Button
            type="button"
            variant="destructive"
            onClick={() => handleRemoveRuntime(target.environmentId)}
          >
            {t('auto.components.sidebar.HostRemoveDialog.7a8b9c0d1e', 'Open settings')}
          </Button>
        ) : (
          <Button
            type="button"
            variant="destructive"
            disabled={busy || !open}
            onClick={() => void runSshRemoval()}
          >
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
            {t('auto.components.sidebar.HostRemoveDialog.8b9c0d1e2f', 'Remove host')}
          </Button>
        )}
      </DialogFooter>
    </>
  )
}
