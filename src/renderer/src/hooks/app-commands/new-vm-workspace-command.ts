import { toast } from 'sonner'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { translate } from '@/i18n/i18n'
import { isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'
import { CLIENT_PLATFORM } from '@/lib/workspace/creation/new-workspace'
import { runBackgroundWorktreeCreation } from '@/lib/workspace/creation/worktree-creation-flow'
import { getSuggestedCreatureName } from '@/lib/workspace/creation/worktree-name-suggestions'
import { ephemeralVmErrorText } from '@/runtime/ephemeral-vm/ephemeral-vm-error-copy'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { selectRepoByIdForActiveWorkspace } from '@/store/repos/active-workspace-repository'
import {
  isTuiAgentEnabled,
  normalizeDefaultTuiAgent
} from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import { errorMessage } from '../../../../shared/errors/error-message'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { getProjectIdentityKey } from '../../../../shared/project/host-setup/project-host-setup-projection'
import { isGitRepoKind } from '../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { OrcaVmRecipe } from '../../../../shared/workspace-setup/orca-yaml-hook-types'
import { loadQuickStartupPlan } from '../composer-state/submission/load-quick-startup-plan'
import { quickLaunchRoutes } from '../composer-state/submission/quick-creation-request'

export type VmRecipeShortcutModalData = {
  recipes: Pick<OrcaVmRecipe, 'id' | 'name'>[]
  choose: (recipeId: string) => void
}

const recipePreferences = new Map<string, string>()

function readRecipePreference(key: string): string | null {
  try {
    return recipePreferences.get(key) ?? localStorage.getItem(key)
  } catch {
    return null
  }
}

function saveRecipePreference(key: string, recipeId: string): void {
  recipePreferences.set(key, recipeId)
  try {
    localStorage.setItem(key, recipeId)
  } catch {
    // Keep the choice for this window even if persistence is unavailable.
  }
}

function openVmSetup(repoId: string | null): void {
  appStoreActions.openSettingsTarget({ pane: 'experimental', repoId, sectionId: 'ephemeral-vms' })
  appStoreActions.openSettingsPage()
}

export function createVmWorkspaceFromShortcut(): void {
  void createVmWorkspace().catch((error: unknown) => toast.error(errorMessage(error)))
}

async function createVmWorkspace(): Promise<void> {
  const origin = useAppStore.getState()
  if (
    isWebClientLocation() ||
    origin.activeView !== 'terminal' ||
    origin.activeModal !== 'none' ||
    isModalBackdropShown()
  ) {
    return
  }
  const focused = selectRepoByIdForActiveWorkspace(origin, origin.activeRepoId)
  if (!focused || !isGitRepoKind(focused)) {
    toast.error(
      translate(
        'workspace.vmShortcut.selectProject',
        'Select a Git project to create a VM workspace.'
      )
    )
    return
  }
  const focusedHostId = getRepoExecutionHostId(focused)
  const projectIds = new Set(
    origin.projectHostSetups
      .filter(({ repoId, hostId }) => repoId === focused.id && hostId === focusedHostId)
      .map(({ projectId }) => projectId)
  )
  if (projectIds.size > 1) {
    openVmSetup(null)
    return
  }
  const projectId = projectIds.values().next().value ?? getProjectIdentityKey(focused)
  const isLocalGit = (repo: Repo): boolean =>
    isGitRepoKind(repo) && getRepoExecutionHostId(repo) === 'local' && !repo.connectionId
  const sources = isLocalGit(focused)
    ? [focused]
    : origin.repos.filter((repo) => isLocalGit(repo) && getProjectIdentityKey(repo) === projectId)
  const source = sources.length === 1 ? sources[0] : undefined

  if (!source || !origin.settings?.experimentalEphemeralVms) {
    openVmSetup(source?.id ?? null)
    return
  }
  const stillFocused = (): boolean => {
    const now = useAppStore.getState()
    return (
      now.activeView === origin.activeView &&
      now.activeWorkspaceKey === origin.activeWorkspaceKey &&
      now.activeWorktreeId === origin.activeWorktreeId &&
      now.activeRepoId === origin.activeRepoId &&
      now.activeWorkspaceExecutionHostId === origin.activeWorkspaceExecutionHostId &&
      now.activeModal === 'none'
    )
  }
  const result = await window.api.ephemeralVm.listRecipes({ repoId: source.id })
  if (result.status === 'error') {
    throw new Error(
      ephemeralVmErrorText({
        error: result.message ?? '',
        errorCode: result.messageCode,
        errorParams: result.messageParams
      })
    )
  }
  const recipes = result.recipes ?? []
  if (recipes.length === 0) {
    if (stillFocused()) {
      openVmSetup(source.id)
    }
    return
  }

  const preferenceKey = `orca.vm-workspace-shortcut.recipe:${projectId}`
  const remembered = recipes.length > 1 ? readRecipePreference(preferenceKey) : null
  const preferred = recipes.length === 1 ? recipes[0] : recipes.find(({ id }) => id === remembered)
  const start = async (recipe: OrcaVmRecipe): Promise<void> => {
    const [retired, { buildQuickComposerStartup }] = await Promise.all([
      window.api.worktrees.listRetiredNames({ repoId: source.id }),
      loadQuickStartupPlan()
    ])
    const state = useAppStore.getState()
    const pending = Object.values(state.pendingWorktreeCreations)
      .filter(({ request }) => request.nameWasGenerated)
      .map(({ request }) => ({ path: request.name }))
    const name = getSuggestedCreatureName({ ...state.worktreesByRepo, pending }, undefined, retired)
    const projectAgent = normalizeDefaultTuiAgent(
      state.projects.find((project) => project.id === projectId)?.config?.agentDefaults?.agent
    )
    const disabled = state.settings?.disabledTuiAgents
    const preferredAgent =
      projectAgent && (projectAgent === 'blank' || isTuiAgentEnabled(projectAgent, disabled))
        ? projectAgent
        : state.settings?.defaultTuiAgent
    const agent =
      preferredAgent && preferredAgent !== 'blank' && isTuiAgentEnabled(preferredAgent, disabled)
        ? preferredAgent
        : null
    const launch = quickLaunchRoutes(state, {
      agent,
      workspace: {
        kind: 'git-worktree',
        repoId: source.id,
        executionHostId: 'runtime:pending-ephemeral-vm'
      },
      prompt: '',
      promptDelivery: 'auto-submit'
    })
    const startup = buildQuickComposerStartup({
      agent,
      prompt: '',
      draftPrompt: null,
      settings: state.settings,
      launchHost: { kind: 'known', platform: CLIENT_PLATFORM, hostKind: 'local' },
      isRemote: false,
      telemetrySource: 'shortcut',
      route: launch.agentLaunchRoute
    })
    runBackgroundWorktreeCreation(
      {
        repoId: source.id,
        ephemeralVmRecipe: {
          sourceRepoId: source.id,
          projectId,
          recipeId: recipe.id,
          checkoutMode: recipe.checkoutMode,
          useRemoteDefaultRef: true
        },
        name,
        nameWasGenerated: true,
        telemetrySource: 'shortcut',
        setupDecision: 'inherit',
        hookPreparation: { executionHostId: 'local', confirmVmRecipe: true },
        worktreeCreateProgressMode: 'indeterminate',
        agent,
        agentLaunchRoute: launch.agentLaunchRoute,
        startupPlan: startup.startupPlan,
        startup: launch.agentLaunchRoute === 'terminal-tui' ? startup.backendStartup : undefined,
        quickTelemetry: startup.telemetry,
        pendingFirstAgentMessageRename: false,
        quickPrompt: '',
        note: ''
      },
      stillFocused()
    )
  }

  if (preferred) {
    await start(preferred)
  } else if (stillFocused()) {
    const data: VmRecipeShortcutModalData = {
      recipes: recipes.map(({ id, name }) => ({ id, name })),
      choose: (recipeId) => {
        const recipe = recipes.find(({ id }) => id === recipeId)
        if (recipe) {
          saveRecipePreference(preferenceKey, recipeId)
          appStoreActions.closeModal()
          void start(recipe).catch((error: unknown) => toast.error(errorMessage(error)))
        }
      }
    }
    appStoreActions.openModal('choose-vm-recipe', data)
  }
}
