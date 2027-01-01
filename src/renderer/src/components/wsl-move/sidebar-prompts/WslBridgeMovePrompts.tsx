import React, { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { ArrowRightLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import type { WslMoveOrchestratorUserAction } from '#shared/wsl-move/wsl-move-orchestrator-types'
import {
  wslBridgeChoiceRecorded,
  wslBridgeDistroProjects,
  wslBridgeMovePrompts,
  type WslBridgeMovePrompt,
  type WslBridgeMovePromptInput
} from './wsl-bridge-move-prompt-eligibility'
import { useWslBridgeOpenedDistros } from './wsl-bridge-opened-distros'
import { useWslMoveOrchestratorStatus } from '../move-status/wsl-move-orchestrator-status'
import { useWslMoveGitDistros } from '../start-move/use-wsl-move-git-distros'
import { useWslMoveProjectDrives } from '../start-move/use-wsl-move-project-drives'
import { useHoldWslSidebarAsk } from './wsl-sidebar-ask-order'
import { SidebarNoticeCard } from '../../sidebar/SidebarNoticeCard'
import { useWslBridgeCardHostSetup } from '../wsl-bridge-host-setup'
import { wslBridgeRemovalMoveStep, wslBridgeRemovalWhy } from './wsl-bridge-removal-copy'
import { moveWslBridgeDistro } from '../start-move/wsl-bridge-move-distro'

const EMPTY_LEGACY_IDS: readonly string[] = []
const NO_REPOS: WslBridgeMovePromptInput['repos'] = []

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

export function WslBridgeMovePromptCard({
  prompt
}: {
  prompt: WslBridgeMovePrompt
}): React.JSX.Element {
  const t = useTranslate()
  const { distro, projects, askedBefore } = prompt
  const bridgeOffline = useAppStoreKey('wslBridgeOffline')
  const { busy, progress } = useWslBridgeCardHostSetup(distro)
  // Setting up a host can take a while: keep the slot so the card isn't swapped out mid-click.
  useHoldWslSidebarAsk('wsl-move', busy)
  const move = (): void => {
    void moveWslBridgeDistro(distro)
  }
  return (
    <SidebarNoticeCard
      icon={ArrowRightLeft}
      label={t('wslMove.bridgePrompt.label', 'Move projects to the {{distro}} host', {
        distro
      })}
      testId="wsl-bridge-move-prompt"
    >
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
        {askedBefore
          ? `${wslBridgeRemovalWhy(bridgeOffline, t)} ${wslBridgeRemovalMoveStep(prompt, t)}`
          : t('wslMove.bridgePrompt.why', 'Git and terminals get faster and more reliable.')}
      </p>
      <p className="text-xs leading-snug text-muted-foreground">
        {t(
          'wslMove.bridgePrompt.waits',
          "Projects with running work can't move until it ends. Orca won't stop it for you."
        )}
      </p>
      {progress ? (
        <p className="text-xs leading-snug text-muted-foreground" aria-live="polite">
          {progress}
        </p>
      ) : null}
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
    </SidebarNoticeCard>
  )
}

/**
 * Distros whose bridge projects could move to their host, before the registry's say; none unless
 * WSL hosts take new work.
 */
export function useWslBridgeMovePrompts(enabled: boolean): WslBridgeMovePrompt[] {
  const repos = useAppStoreKey('repos')
  const folders = useAppStore(selectFolderWorkspaces)
  const statuses = useAppStoreKey('wslHostStatuses')
  const environments = useAppStoreKey('runtimeEnvironments')
  const legacyIds = useAppStoreKey(
    'settings',
    (settings) => settings?.wslDriveLegacyGitRepoIds ?? EMPTY_LEGACY_IDS
  )
  const records = useWslMoveOrchestratorStatus((s) => s.records)
  const recordsLoaded = useWslMoveOrchestratorStatus((s) => s.choicesLoaded)
  const opened = useWslBridgeOpenedDistros((s) => s.opened)
  const openedAt = useWslBridgeOpenedDistros((s) => s.openedAt)
  const [mountedAt] = useState(() => Date.now())
  // Without a project in a distro no drive changes the answer, so main isn't asked.
  const asksDrives = useMemo(
    () =>
      enabled &&
      wslBridgeDistroProjects({ repos, folders: folders ?? [], settings: null }).size > 0,
    [enabled, repos, folders]
  )
  const mappedDrives = useWslMoveProjectDrives(
    asksDrives ? repos : NO_REPOS,
    asksDrives ? folders : null
  )
  const gitDistros = useWslMoveGitDistros(asksDrives ? repos : NO_REPOS)
  return useMemo(
    () =>
      wslBridgeMovePrompts({
        enabled,
        recordsLoaded,
        records,
        repos,
        folders: folders ?? [],
        settings: { wslDriveLegacyGitRepoIds: legacyIds },
        hostStatuses: Object.values(statuses),
        environments,
        openedDistros: opened,
        now: Math.max(mountedAt, openedAt),
        mappedDrives,
        gitDistros
      }),
    [
      enabled,
      recordsLoaded,
      records,
      repos,
      folders,
      legacyIds,
      statuses,
      environments,
      opened,
      mountedAt,
      openedAt,
      mappedDrives,
      gitDistros
    ]
  )
}
