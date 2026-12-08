import React, { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { ArrowRightLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import type { WslMoveOrchestratorUserAction } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { isWslHostsSettingOn } from '../../../../shared/remote-runtime/wsl-hosts/wsl-hosts-setting'
import { addWslHostDistro } from '../sidebar/host-admission/wsl/add-wsl-host-distro'
import { wslHostAddRefusalMessage } from '../sidebar/host-admission/wsl/wsl-host-failure-text'
import { runWslDistroAsHost } from '../sidebar/project-admission/host-selection/wsl-host-offer-actions'
import {
  wslBridgeChoiceRecorded,
  wslBridgeMovePrompts,
  type WslBridgeMovePrompt
} from './wsl-bridge-move-prompt-eligibility'
import { useWslBridgeOpenedDistros } from './wsl-bridge-opened-distros'
import { useWslSidebarAskTurn } from './wsl-sidebar-ask-order'
import { openWslMoveDialogFor } from './wsl-move-entry'
import { useWslMoveOrchestratorStatus } from './wsl-move-orchestrator-status'
import { findWslHostForDistro } from './wsl-move-scope-rows'

const EMPTY_LEGACY_IDS: readonly string[] = []

/** Opens the existing move for the distro; a distro with no host yet is added first, as the add offer does. */
async function moveDistro(distro: string): Promise<void> {
  if (!findWslHostForDistro(useAppStore.getState().runtimeEnvironments, distro)) {
    // The user's click is what may start it, as with the add-project offer's "Run as host".
    const refusal = await runWslDistroAsHost(distro, {
      readWslHostsSetting: () => isWslHostsSettingOn(useAppStore.getState().settings),
      updateSettings: (updates) => useAppStore.getState().updateSettingsOrThrow(updates),
      addWslHost: addWslHostDistro
    })
    if (refusal) {
      toast.error(wslHostAddRefusalMessage(refusal))
      return
    }
  }
  openWslMoveDialogFor(distro)
}

async function recordChoice(
  distro: string,
  action: Extract<WslMoveOrchestratorUserAction, 'not-now' | 'decline'>
): Promise<void> {
  // The status publish that follows hides the prompt; a refusal leaves it up to try again.
  const reply = await window.api.wslMove
    .orchestratorUserAction({ distro, action })
    .catch(() => null)
  if (!reply) {
    toast.error(
      translate('wslMove.bridgePrompt.choiceFailed', "Couldn't save your choice. Try again.")
    )
  } else if (!wslBridgeChoiceRecorded(action, reply.record)) {
    // A move of the distro was running, which keeps its state until it ends.
    toast.error(
      translate(
        'wslMove.bridgePrompt.choiceBusy',
        "Couldn't save that choice while {{distro}} is busy. Try again in a moment.",
        { distro }
      )
    )
  }
}

function WslBridgeMovePromptCard({ prompt }: { prompt: WslBridgeMovePrompt }): React.JSX.Element {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const { distro, projects } = prompt
  const move = (): void => {
    setBusy(true)
    void moveDistro(distro).finally(() => setBusy(false))
  }
  return (
    <section
      aria-label={t('wslMove.bridgePrompt.label', 'Move projects to the {{distro}} host', {
        distro
      })}
      data-testid="wsl-bridge-move-prompt"
      className="mx-2 mb-2 shrink-0 rounded-md border border-border bg-worktree-sidebar-accent/40 p-2.5 text-worktree-sidebar-foreground"
    >
      <div className="flex items-start gap-2">
        <ArrowRightLeft className="mt-px size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0 flex-1 space-y-1.5">
          <p className="text-xs font-semibold leading-snug">
            {projects === 1
              ? t('wslMove.bridgePrompt.titleOne', 'Move 1 project to the {{distro}} host', {
                  distro
                })
              : t('wslMove.bridgePrompt.titleMany', 'Move {{n}} projects to the {{distro}} host', {
                  n: projects,
                  distro
                })}
          </p>
          <p className="text-xs leading-snug text-muted-foreground">
            {t('wslMove.bridgePrompt.why', 'Git and terminals get faster and more reliable.')}
          </p>
          <p className="text-xs leading-snug text-muted-foreground">
            {t(
              'wslMove.bridgePrompt.waits',
              "If something is still running in these projects, the move waits for it. Orca doesn't stop it for you."
            )}
          </p>
          <div className="flex flex-wrap gap-1.5">
            <Button type="button" size="xs" onClick={move} disabled={busy}>
              {busy
                ? t('auto.components.sidebar.AddWslHostFormPanel.adding', 'Setting up…')
                : t('wslMove.bridgePrompt.move', 'Move…')}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => void recordChoice(distro, 'not-now')}
            >
              {t('wslMove.bridgePrompt.notNow', 'Not now')}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() => void recordChoice(distro, 'decline')}
            >
              {t('wslMove.bridgePrompt.dontAskAgain', "Don't ask again")}
            </Button>
          </div>
        </div>
      </div>
    </section>
  )
}

/** Sidebar cards, one per distro whose bridge projects could move to its host. Mounted only while WSL hosts take new work. */
export default function WslBridgeMovePrompts(): React.JSX.Element | null {
  const repos = useAppStore((s) => s.repos)
  const folders = useAppStore(selectFolderWorkspaces)
  const statuses = useAppStore((s) => s.wslHostStatuses)
  const legacyIds = useAppStore((s) => s.settings?.wslDriveLegacyGitRepoIds ?? EMPTY_LEGACY_IDS)
  const records = useWslMoveOrchestratorStatus((s) => s.records)
  const recordsLoaded = useWslMoveOrchestratorStatus((s) => s.choicesLoaded)
  const opened = useWslBridgeOpenedDistros((s) => s.opened)
  const openedAt = useWslBridgeOpenedDistros((s) => s.openedAt)
  const [mountedAt] = useState(() => Date.now())
  const prompts = useMemo(
    () =>
      wslBridgeMovePrompts({
        enabled: true,
        recordsLoaded,
        records,
        repos,
        folders: folders ?? [],
        settings: { wslDriveLegacyGitRepoIds: legacyIds },
        hostStatuses: Object.values(statuses),
        openedDistros: opened,
        now: Math.max(mountedAt, openedAt)
      }),
    [recordsLoaded, records, repos, folders, legacyIds, statuses, opened, mountedAt, openedAt]
  )
  const myTurn = useWslSidebarAskTurn('wsl-move', prompts.length > 0)
  if (!myTurn) {
    return null
  }
  return (
    <>
      {prompts.map((prompt) => (
        <WslBridgeMovePromptCard key={prompt.distro} prompt={prompt} />
      ))}
    </>
  )
}
