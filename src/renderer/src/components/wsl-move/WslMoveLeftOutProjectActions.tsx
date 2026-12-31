import React, { useMemo, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { useRemovalLostTextLines } from '@/components/sidebar/workspace-actions/deletion/use-removal-lost-texts'
import type { WorktreePurgeTarget } from '@/store/slices/worktrees/teardown/purge/worktree-purge-target'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  wslMoveAddOnHostConfirm,
  wslMoveOpenChatsClose,
  wslMoveOpenTerminalsClose,
  wslMoveOutsideFoldersStay,
  wslMoveRemoveLeavesHistory
} from './wsl-move-left-out-copy'
import {
  addWslMoveLeftOutOnHost,
  openWslMoveLeftOutRemoval,
  removeWslMoveLeftOutFolder,
  wslMoveLeftOutStep,
  type WslMoveLeftOutProject
} from './wsl-move-left-out-project'

/** "Add on host", then "Remove from this computer" once the host has the folder. Each asks first. */
export function WslMoveLeftOutProjectActions({
  project,
  name,
  distro
}: {
  project: WslMoveLeftOutProject
  name: string
  distro: string
}): React.JSX.Element | null {
  const t = useTranslate()
  // The step it was opened for: the host can get the folder while it is open.
  const [confirmingStep, setConfirmingStep] = useState<'add' | 'remove' | null>(null)
  const [running, setRunning] = useState(false)
  // The host may answer with another path: a symlink's, or the project a linked worktree is part of.
  const [added, setAdded] = useState<Repo | null>(null)
  const step = useAppStoreFields(['repos', 'folderWorkspaces', 'runtimeEnvironments'], (s) =>
    wslMoveLeftOutStep(s, added ? { ...project, onHost: true } : project, distro)
  )
  const folderKey = project.kind === 'folder' ? folderWorkspaceKey(project.id) : null
  const openTerminals = useAppStoreFields(['tabsByWorktree', 'ptyIdsByTabId'], (s) =>
    folderKey
      ? (s.tabsByWorktree[folderKey] ?? []).filter(
          (tab) => (s.ptyIdsByTabId[tab.id]?.length ?? 0) > 0
        ).length
      : 0
  )
  const openChats = useAppStoreKey('unifiedTabsByWorktree', (tabs) =>
    folderKey
      ? (tabs[folderKey] ?? []).filter((tab) => tab.contentType === 'agent-session').length
      : 0
  )
  const removed = useMemo<WorktreePurgeTarget[]>(
    () => (folderKey ? [{ id: folderKey, hostId: LOCAL_EXECUTION_HOST_ID }] : []),
    [folderKey]
  )
  const lostTextLines = useRemovalLostTextLines(removed)
  if (!step) {
    return null
  }
  const addLabel = t('wslMove.orchestrator.addOnHost', 'Add on host')
  const removeLabel = t('wslMove.leftOut.remove', 'Remove from this computer')
  const run = (): void => {
    setConfirmingStep(null)
    setRunning(true)
    void (
      step === 'add'
        ? addWslMoveLeftOutOnHost(project, name, distro).then(setAdded)
        : removeWslMoveLeftOutFolder(project.id, name)
    )
      .catch(console.error)
      .finally(() => setRunning(false))
  }
  return (
    <div className="mt-1 space-y-1.5">
      {step === 'remove' && !project.onHost ? (
        <p>
          {added && added.path !== project.hostPath
            ? t(
                'wslMove.leftOut.nowInHostProject',
                'On the {{distro}} host, its folder opens in the project at {{path}}.',
                { distro, path: added.path }
              )
            : t(
                'wslMove.leftOut.nowOnHost',
                'Its folder is now a project on the {{distro}} host.',
                { distro }
              )}
        </p>
      ) : null}
      {confirmingStep === step ? (
        <div className="space-y-1.5 rounded-md border border-border p-2" role="alert">
          {step === 'add' ? (
            <>
              <p className="text-foreground">{wslMoveAddOnHostConfirm(project.kind, distro, t)}</p>
              {project.hasOutsideFolders ? (
                <p className="text-foreground">{wslMoveOutsideFoldersStay(distro, t)}</p>
              ) : null}
            </>
          ) : (
            <>
              <p className="text-foreground">
                {t(
                  'wslMove.leftOut.removeFolderConfirm',
                  'This only removes {{name}} from Orca on this computer. Its files stay where they are, and its group’s Archive script doesn’t run.',
                  { name }
                )}
              </p>
              {openTerminals > 0 ? (
                <p className="font-medium text-foreground">
                  {wslMoveOpenTerminalsClose(openTerminals, t)}
                </p>
              ) : null}
              {openChats > 0 ? (
                <p className="font-medium text-foreground">{wslMoveOpenChatsClose(openChats, t)}</p>
              ) : null}
              {lostTextLines.map((line) => (
                <p key={line} className="font-medium text-foreground">
                  {line}
                </p>
              ))}
              <p>{wslMoveRemoveLeavesHistory(distro, t)}</p>
            </>
          )}
          <div className="flex gap-2">
            <Button
              type="button"
              size="xs"
              variant={step === 'add' ? 'default' : 'destructive'}
              onClick={run}
            >
              {step === 'add' ? addLabel : removeLabel}
            </Button>
            <Button type="button" variant="ghost" size="xs" onClick={() => setConfirmingStep(null)}>
              {t('wslMove.cancel', 'Cancel')}
            </Button>
          </div>
        </div>
      ) : (
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={running}
          onClick={() =>
            step === 'remove' && project.kind === 'repo'
              ? openWslMoveLeftOutRemoval(project.id, name, distro)
              : setConfirmingStep(step)
          }
        >
          {step === 'remove'
            ? removeLabel
            : running
              ? t('wslMove.leftOut.adding', 'Adding…')
              : addLabel}
        </Button>
      )}
    </div>
  )
}
