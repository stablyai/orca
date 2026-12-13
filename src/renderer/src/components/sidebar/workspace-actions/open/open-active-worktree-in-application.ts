import { useAppStore } from '@/store'
import { shortcutPlatform } from '@/app-shell/chrome/app-window-chrome'
import type { AppState } from '@/store/types'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import { selectRepoByIdForActiveWorkspace } from '@/store/repos/active-workspace-repository'
import { resolveWorktreeRowOpenInRuntimeOwner } from '@/lib/workspace/ownership/worktree-row-open-in-owner'
import { findOpenInApplicationForKeybinding } from '@/lib/files/os-open/open-in-keybindings'
import { NO_OPEN_IN_APPLICATIONS } from '@/lib/files/os-open/open-in-application-selection'
import type {
  KeybindingInput,
  KeybindingMatchOptions,
  KeybindingOverrides
} from '../../../../../../shared/keybindings/types'
import type { OpenInApplication } from '../../../../../../shared/ui-chrome/ui-chrome-types'
import { openWorktreePath } from './WorktreeOpenInMenu'
import type { ShortcutDispatchInput } from '@/lib/app-commands/app-command-handlers'

/** Opens the active workspace like its sidebar row's Open in item; false when no workspace is active. */
export function openActiveWorktreeInApplication(
  state: AppState,
  application: OpenInApplication
): boolean {
  // Folder workspaces live outside worktreesByRepo; the known-workspace lookup resolves them as the sidebar does.
  const worktree = state.activeWorktreeId
    ? findKnownWorktreeById(
        state,
        state.activeWorktreeId,
        state.activeWorkspaceExecutionHostId ?? undefined
      )
    : null
  if (!worktree) {
    return false
  }
  const owner = resolveWorktreeRowOpenInRuntimeOwner(state, worktree)
  const repo = selectRepoByIdForActiveWorkspace(state, worktree.repoId)
  void openWorktreePath({
    target: 'external-editor',
    worktreePath: worktree.path,
    connectionId: owner.connectionId ?? repo?.connectionId ?? null,
    runtimeEnvironmentId: owner.runtimeEnvironmentId,
    ownerUnresolved: owner.ownerUnresolved,
    workspace: { workspaceId: worktree.id, hostId: worktree.hostId },
    openInApplicationId: application.id,
    command: application.command
  })
  return true
}

/** Runs the Open in application bound to this chord, if any; true when the key was claimed. */
export function runOpenInKeybinding(
  input: KeybindingInput & Pick<ShortcutDispatchInput, 'preventDefault' | 'stopPropagation'>,
  overrides: KeybindingOverrides | undefined,
  options: KeybindingMatchOptions
): boolean {
  const state = useAppStore.getState()
  if (!state.activeWorktreeId) {
    return false
  }
  const application = findOpenInApplicationForKeybinding(
    state.settings?.openInApplications ?? NO_OPEN_IN_APPLICATIONS,
    input,
    shortcutPlatform,
    overrides,
    options
  )
  if (!application || !openActiveWorktreeInApplication(state, application)) {
    return false
  }
  input.preventDefault()
  input.stopPropagation?.()
  return true
}
