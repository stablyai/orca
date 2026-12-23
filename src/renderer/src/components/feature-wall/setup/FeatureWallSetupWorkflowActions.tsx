import { useStatusAnnouncement } from '@/hooks/use-status-announcement'
import { useRequiredField } from '@/components/ui/field-error'
import { useCallback, useMemo, useState } from 'react'
import { ArrowUpRight, Check, Plus, Save, Settings } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isSameRepoRow } from '@/store/repos/repo-host-identity'
import { useAllWorktrees } from '@/store/slices/worktrees/listing/use-worktree-catalog'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { getDefaultRepoHookSettings } from '../../../../../shared/workspace-setup/repo-hook-settings-defaults'
import { isGitRepoKind } from '../../../../../shared/repository/repo-kind'
import type { RepoHookSettings } from '../../../../../shared/workspace-setup/orca-yaml-hook-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import { getRepositoryLocalCommandsSectionId } from '../../settings/repository/repository-settings-targets'
import {
  requestContextualTourWhenReady,
  type RequestContextualTourWhenReadyArgs
} from '../../contextual-tours/request-contextual-tour-when-ready'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

export function setupGuideProjectPrompt(): string {
  return translate(
    'auto.components.feature.wall.FeatureWallSetupWorkflowActions.addProjectFirst',
    "First add a project you'd like to work on."
  )
}

export function promptForSetupGuideProject(openModal: (modal: 'add-repo') => void): void {
  openModal('add-repo')
  toast.message(setupGuideProjectPrompt())
}

export function getSetupGuideGitRepo(
  repos: readonly Repo[],
  activeRepoId: string | null
): Repo | null {
  const activeRepo = activeRepoId
    ? repos.find((entry) => entry.id === activeRepoId && isGitRepoKind(entry))
    : undefined
  return activeRepo ?? repos.find((entry) => isGitRepoKind(entry)) ?? null
}

export function AddReposAction(): React.JSX.Element {
  const t = useTranslate()
  const openModal = appStoreActions.openModal
  return (
    <Button type="button" size="sm" className="w-fit gap-2" onClick={() => openModal('add-repo')}>
      <Plus className="size-3.5" />
      {t('auto.components.feature.wall.FeatureWallSetupWorkflowActions.522cce9e33', 'Add project')}
    </Button>
  )
}

export function WorkspacesAction(props: { done: boolean }): React.JSX.Element | null {
  const t = useTranslate()
  const openModal = appStoreActions.openModal
  const activeRepoId = useAppStoreKey('activeRepoId')
  const repos = useAppStoreKey('repos')
  const repo = getSetupGuideGitRepo(repos, activeRepoId)
  if (props.done) {
    return null
  }

  return (
    <Button
      type="button"
      size="sm"
      className="w-fit gap-2"
      onClick={() => {
        cancelPendingSetupGuideTourRequest()
        if (!repo) {
          promptForSetupGuideProject(openModal)
          return
        }
        const tourRequestId = createSetupGuideTourRequestId()
        openModal('new-workspace-composer', {
          initialRepoId: repo.id,
          telemetrySource: 'unknown',
          contextualTourSource: 'setup_guide_parallel_work',
          setupGuideTourRequestId: tourRequestId
        })
        requestSetupGuideTourWhenReady({
          id: 'workspace-creation',
          source: 'setup_guide_parallel_work',
          wasFeaturePreviouslyInteracted: false,
          shouldContinue: () => isSetupGuideWorkspaceComposerRequestCurrent(tourRequestId)
        })
      }}
    >
      <ArrowUpRight className="size-3.5" />
      {t('auto.components.feature.wall.FeatureWallSetupWorkflowActions.f0bbf7da77', 'Try it out')}
    </Button>
  )
}

export function SetupScriptAction(): React.JSX.Element {
  const t = useTranslate()
  const repos = useAppStoreKey('repos')
  const activeRepoId = useAppStoreKey('activeRepoId')
  const closeModal = appStoreActions.closeModal
  const openSettingsPage = appStoreActions.openSettingsPage
  const openSettingsTarget = appStoreActions.openSettingsTarget
  const setSettingsSearchQuery = appStoreActions.setSettingsSearchQuery
  const updateRepo = appStoreActions.updateRepo
  const repo = getSetupGuideGitRepo(repos, activeRepoId)
  const canConfigure = repo !== null
  const [setupScript, setSetupScript] = useState('pnpm install')

  const { announce, message, clear, statusRegion } = useStatusAnnouncement(1800)
  const [saving, setSaving] = useState(false)
  const scriptField = useRequiredField(setupScript)
  const [seededFromRepo, setSeededFromRepo] = useState<Repo | null>(null)
  if (
    seededFromRepo !== repo &&
    (!seededFromRepo ||
      !repo ||
      !isSameRepoRow(seededFromRepo, repo) ||
      seededFromRepo.path !== repo.path ||
      seededFromRepo.addedAt !== repo.addedAt ||
      seededFromRepo.hookSettings?.scripts?.setup !== repo.hookSettings?.scripts?.setup)
  ) {
    setSeededFromRepo(repo)
    setSetupScript(repo?.hookSettings?.scripts?.setup?.trim() || 'pnpm install')
  }

  const openLocalCommandSettings = useCallback(() => {
    if (!repo || !isGitRepoKind(repo)) {
      return
    }
    setSettingsSearchQuery('')
    openSettingsTarget({
      pane: 'repo',
      repoId: repo.id,
      sectionId: getRepositoryLocalCommandsSectionId(repo.id)
    })
    closeModal()
    openSettingsPage()
  }, [closeModal, openSettingsPage, openSettingsTarget, repo, setSettingsSearchQuery])

  const handleSaveSetupScript = useCallback(async () => {
    if (!repo || !isGitRepoKind(repo)) {
      return
    }
    const current = repo.hookSettings
    const defaults = getDefaultRepoHookSettings()
    const nextHookSettings: RepoHookSettings = {
      ...defaults,
      ...current,
      setupRunPolicy: current?.setupRunPolicy ?? defaults.setupRunPolicy,
      scripts: {
        ...defaults.scripts,
        ...current?.scripts,
        setup: setupScript.trim()
      }
    }
    clear()
    setSaving(true)
    const updated = await updateRepo(
      repo.id,
      { hookSettings: nextHookSettings },
      { hostId: getRepoExecutionHostId(repo), expectedRepo: repo }
    ).finally(() => setSaving(false))
    if (updated) {
      announce(
        translate(
          'auto.components.feature.wall.FeatureWallSetupWorkflowActions.6299297dac',
          'Setup script saved'
        )
      )
    } else {
      toast.error(
        translate(
          'auto.components.feature.wall.FeatureWallSetupWorkflowActions.a7463915b6',
          'Failed to save setup script'
        )
      )
    }
  }, [announce, clear, repo, setupScript, updateRepo])

  // Why: disabled inputs with the prerequisite in fine print read as broken; lead with the fix.
  if (!canConfigure) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          {t(
            'auto.components.feature.wall.FeatureWallSetupWorkflowActions.486c2f4d8d',
            'Add a git project first, then configure the setup script for that repository.'
          )}
        </p>
        <AddReposAction />
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <div className="grid max-w-2xl gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
        <Input
          {...scriptField.props}
          value={setupScript}
          disabled={saving}
          onChange={(event) => {
            clear()
            setSetupScript(event.target.value)
          }}
          placeholder={t(
            'auto.components.feature.wall.FeatureWallSetupWorkflowActions.5c5b65044e',
            'pnpm install'
          )}
          aria-label={t(
            'auto.components.feature.wall.FeatureWallSetupWorkflowActions.88469e926b',
            'Setup script'
          )}
          className="font-mono text-sm"
        />
        <Button
          type="button"
          size="sm"
          className="gap-2"
          disabled={saving}
          onClick={() => {
            if (scriptField.validate()) {
              void handleSaveSetupScript()
            }
          }}
        >
          {message ? <Check className="size-3.5" /> : <Save className="size-3.5" />}
          {message
            ? t('agentCliUpdate.saved', 'Saved')
            : t('auto.components.feature.wall.FeatureWallSetupWorkflowActions.14327073cc', 'Save')}
        </Button>
        {statusRegion}
        {scriptField.hint}
      </div>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="w-fit gap-2 px-0 text-muted-foreground hover:bg-transparent hover:text-foreground"
        onClick={openLocalCommandSettings}
      >
        <Settings className="size-3.5" />
        {t(
          'auto.components.feature.wall.FeatureWallSetupWorkflowActions.00078a6134',
          'View in settings'
        )}
      </Button>
    </div>
  )
}

export function useSetupTargetWorktree(): Worktree | null {
  const allWorktrees = useAllWorktrees()
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  return useMemo(
    () =>
      allWorktrees.find((worktree) => worktree.id === activeWorktreeId) ?? allWorktrees[0] ?? null,
    [activeWorktreeId, allWorktrees]
  )
}

let pendingSetupGuideTourCancel: (() => void) | null = null
let setupGuideTourRequestSequence = 0

function createSetupGuideTourRequestId(): string {
  setupGuideTourRequestSequence += 1
  return `setup-guide-tour-${setupGuideTourRequestSequence}`
}

export function cancelPendingSetupGuideTourRequest(): void {
  pendingSetupGuideTourCancel?.()
  pendingSetupGuideTourCancel = null
}

export function requestSetupGuideTourWhenReady(args: RequestContextualTourWhenReadyArgs): void {
  cancelPendingSetupGuideTourRequest()
  pendingSetupGuideTourCancel = requestContextualTourWhenReady(args)
}

export function isSetupGuideWorkspaceComposerRequestCurrent(requestId: string): boolean {
  const state = useAppStore.getState()
  const modalData = state.modalData as { setupGuideTourRequestId?: unknown }
  return (
    state.activeModal === 'new-workspace-composer' &&
    modalData.setupGuideTourRequestId === requestId
  )
}
