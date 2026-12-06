import { homedir } from 'node:os'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { OrcaWorkspaceLayout } from '../../../shared/worktree/paths/orca-workspace-layout'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { expandLeadingHomePath } from '../../filesystem/home-path-expansion'
import { normalizeWorkspaceDirInput } from '../../../shared/worktree/paths/workspace-dir-input'

/** A raw ~ or padded absolute path resolves inside each repo (#34944, STA-14308); normalize at the store boundary. */
export function normalizeWorkspaceDirSetting(
  settings: Partial<GlobalSettings>
): Partial<GlobalSettings> {
  const normalized = { ...settings }
  if ('workspaceDir' in settings) {
    if (typeof settings.workspaceDir === 'string' && settings.workspaceDir.trim()) {
      normalized.workspaceDir = expandLeadingHomePath(
        normalizeWorkspaceDirInput(settings.workspaceDir, process.platform === 'win32'),
        homedir()
      )
    } else {
      delete normalized.workspaceDir
    }
  }
  if ('workspaceDirHistory' in settings) {
    const entries = Array.isArray(settings.workspaceDirHistory) ? settings.workspaceDirHistory : []
    normalized.workspaceDirHistory = entries.filter(
      (layout) =>
        typeof layout?.path === 'string' &&
        layout.path.trim().length > 0 &&
        typeof layout.nestWorkspaces === 'boolean'
    )
  }
  return normalized
}

/** Keep a repaired saved spelling in history so checkouts under its old root keep their visibility. */
export function normalizeLoadedWorkspaceDirSetting(
  settings: Partial<GlobalSettings>,
  defaults: GlobalSettings
): Partial<GlobalSettings> {
  const normalized = normalizeWorkspaceDirSetting(settings)
  if (normalized.workspaceDir === undefined || normalized.workspaceDir === settings.workspaceDir) {
    return normalized
  }
  const history = buildWorkspaceDirHistoryForUpdate(
    { ...defaults, ...normalized, workspaceDir: settings.workspaceDir ?? defaults.workspaceDir },
    { workspaceDir: normalized.workspaceDir }
  )
  return history ? { ...normalized, workspaceDirHistory: history } : normalized
}

export function buildWorkspaceDirHistoryForUpdate(
  current: GlobalSettings,
  updates: Partial<GlobalSettings>
): OrcaWorkspaceLayout[] | null {
  if (!('workspaceDir' in updates) && !('nestWorkspaces' in updates)) {
    return null
  }
  const nextPath = updates.workspaceDir ?? current.workspaceDir
  const nextNestWorkspaces = updates.nestWorkspaces ?? current.nestWorkspaces
  if (
    normalizeRuntimePathForComparison(nextPath) ===
      normalizeRuntimePathForComparison(current.workspaceDir) &&
    nextNestWorkspaces === current.nestWorkspaces
  ) {
    return null
  }

  const previousLayout = {
    path: current.workspaceDir,
    nestWorkspaces: current.nestWorkspaces
  }
  const existing = current.workspaceDirHistory ?? []
  const next = [...existing]
  const previousKey = getWorkspaceLayoutHistoryKey(previousLayout)
  if (!next.some((layout) => getWorkspaceLayoutHistoryKey(layout) === previousKey)) {
    next.push(previousLayout)
  }
  return next
}

export function getWorkspaceLayoutHistoryKey(layout: OrcaWorkspaceLayout): string {
  return `${normalizeRuntimePathForComparison(layout.path)}:${layout.nestWorkspaces}`
}
