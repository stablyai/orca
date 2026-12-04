import type { AppState } from '@/store/types'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  getDefaultWakaTimeSettings,
  normalizeWakaTimeSettings,
  type WakaTimeActivityEvent,
  type WakaTimeCategory,
  type WakaTimeOpenProject
} from '../../../../shared/wakatime/wakatime-types'

export type ResolvedWorkspaceContext = {
  project?: string
  projectFolder?: string
  branch?: string
  isRemote: boolean
}

const DOC_FILE_EXTENSIONS = new Set(['.md', '.mdx', '.txt', '.rst', '.adoc'])
const TEST_FILE_PATTERN = /(\.(test|spec)\.[^./\\]+$|__tests__[/\\])/i

function getFileExtension(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/')
  const lastSlash = normalized.lastIndexOf('/')
  const name = lastSlash === -1 ? normalized : normalized.slice(lastSlash + 1)
  const dot = name.lastIndexOf('.')
  return dot === -1 ? '' : name.slice(dot).toLowerCase()
}

export function inferFileCategory(
  filePath: string,
  mode?: string,
  isReading?: boolean
): WakaTimeCategory {
  if (mode === 'diff' || mode === 'conflict-review') {
    return 'code reviewing'
  }
  if (mode === 'check-details') {
    return 'debugging'
  }
  if (mode === 'git-graph') {
    return 'browsing'
  }
  if (mode === 'markdown-preview' || DOC_FILE_EXTENSIONS.has(getFileExtension(filePath))) {
    return 'writing docs'
  }
  if (TEST_FILE_PATTERN.test(filePath)) {
    return 'writing tests'
  }
  return isReading ? 'researching' : 'coding'
}

export function resolveWorkspaceContext(
  state: AppState,
  worktreeId: string | null | undefined
): ResolvedWorkspaceContext {
  const targetId = worktreeId ?? state.activeWorktreeId
  if (!targetId) {
    return { isRemote: false }
  }

  for (const worktrees of Object.values(selectWorktreesByRepo(state))) {
    const worktree = worktrees.find((item) => item.id === targetId)
    if (worktree) {
      const repo = state.repos.find((item) => item.id === worktree.repoId)
      const isRemote =
        (worktree.hostId !== undefined && worktree.hostId !== 'local') ||
        (repo?.executionHostId !== undefined && repo.executionHostId !== 'local')
      return {
        project: repo?.displayName || worktree.displayName,
        projectFolder: worktree.path,
        branch: worktree.branch || undefined,
        isRemote
      }
    }
  }

  const folderWorkspace = selectFolderWorkspaces(state).find((item) => item.id === targetId)
  if (folderWorkspace) {
    const isRemote =
      folderWorkspace.executionHostId !== undefined && folderWorkspace.executionHostId !== 'local'
    return {
      project: folderWorkspace.name,
      projectFolder: folderWorkspace.folderPath,
      isRemote
    }
  }

  return { isRemote: false }
}

export function resolveOpenProjects(state: AppState): WakaTimeOpenProject[] {
  const worktreeIds = new Set<string>()
  for (const [worktreeId, tabs] of Object.entries(state.unifiedTabsByWorktree)) {
    if (tabs.length > 0) {
      worktreeIds.add(worktreeId)
    }
  }
  for (const file of state.openFiles) {
    if (file.worktreeId) {
      worktreeIds.add(file.worktreeId)
    }
  }
  if (state.activeWorktreeId) {
    worktreeIds.add(state.activeWorktreeId)
  }

  const byFolder = new Map<string, WakaTimeOpenProject>()
  for (const worktreeId of worktreeIds) {
    const ctx = resolveWorkspaceContext(state, worktreeId)
    if (!ctx.projectFolder || !ctx.project) {
      continue
    }
    if (!byFolder.has(ctx.projectFolder)) {
      byFolder.set(ctx.projectFolder, {
        project: ctx.project,
        projectFolder: ctx.projectFolder,
        branch: ctx.branch,
        isRemote: ctx.isRemote
      })
    }
  }
  return [...byFolder.values()]
}

function resolveBrowserEntity(
  rawUrl: string,
  mode: 'domain' | 'url'
): { entity: string; entityType: 'domain' | 'url' } | null {
  const trimmed = rawUrl.trim()
  if (!trimmed || trimmed === 'about:blank') {
    return null
  }
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null
    }
    if (mode === 'domain') {
      return { entity: parsed.hostname, entityType: 'domain' }
    }
    return { entity: `${parsed.origin}${parsed.pathname}`, entityType: 'url' }
  } catch {
    return null
  }
}

function buildEditorFileEvent(
  file: AppState['openFiles'][number],
  ctx: ResolvedWorkspaceContext,
  isRapidTabSwitching?: boolean
): WakaTimeActivityEvent {
  return {
    entity: file.filePath,
    entityType: 'file',
    category: isRapidTabSwitching ? 'browsing' : inferFileCategory(file.filePath, file.mode),
    source: file.mode === 'diff' || file.mode === 'conflict-review' ? 'git-review' : 'editor',
    language: file.language,
    isUnsavedEntity: file.isDirty || undefined,
    ...ctx
  }
}

export function resolveCurrentActivityEvent(
  state: AppState,
  options?: { isRapidTabSwitching?: boolean }
): WakaTimeActivityEvent | null {
  const settings = normalizeWakaTimeSettings(state.settings?.wakatime, getDefaultWakaTimeSettings())
  const worktreeId = state.activeWorktreeId
  const ctx = resolveWorkspaceContext(state, worktreeId)

  if (state.activeView === 'tasks') {
    return {
      entity: ctx.project ? `Orca Tasks (${ctx.project})` : 'Orca Tasks',
      entityType: 'app',
      category: 'browsing',
      source: 'workspace',
      ...ctx
    }
  }
  if (
    state.activeView === 'automations' ||
    state.activeView === 'skills' ||
    state.activeView === 'plugins'
  ) {
    return {
      entity: `Orca ${state.activeView}`,
      entityType: 'app',
      category: 'coding',
      source: 'workspace',
      ...ctx
    }
  }
  if (state.activeView === 'settings') {
    return null
  }

  const activeTab = worktreeId ? state.getActiveTab(worktreeId) : null

  if (activeTab) {
    if (activeTab.contentType === 'browser') {
      const pages = state.browserPagesByWorkspace[activeTab.entityId] ?? []
      const workspaces = worktreeId ? (state.browserTabsByWorktree[worktreeId] ?? []) : []
      const workspace = workspaces.find((ws) => ws.id === activeTab.entityId)
      const activePage = pages.find((page) => page.id === workspace?.activePageId) ?? pages[0]
      if (!activePage?.url) {
        return null
      }
      const target = resolveBrowserEntity(activePage.url, settings.browserTrackMode)
      if (!target) {
        return null
      }
      return {
        entity: target.entity,
        entityType: target.entityType,
        category: 'browsing',
        source: 'browser',
        ...ctx
      }
    }

    if (activeTab.contentType === 'agent-session' || activeTab.contentType === 'room') {
      const base = activeTab.agentSessionAgent
        ? `Orca Agent (${activeTab.agentSessionAgent})`
        : 'Orca Agent Session'
      return {
        entity: ctx.project ? `${base} - ${ctx.project}` : base,
        entityType: 'app',
        category: 'communicating',
        source: 'agent',
        isAiActivity: true,
        ...ctx
      }
    }
    if (activeTab.contentType === 'terminal') {
      return {
        entity: ctx.project
          ? `Orca Terminal (${ctx.project})`
          : (activeTab.label ?? 'Orca Terminal'),
        entityType: 'app',
        category: 'coding',
        source: 'terminal',
        ...ctx
      }
    }

    if (activeTab.contentType === 'diff' || activeTab.contentType === 'conflict-review') {
      const file = state.openFiles.find((f) => f.id === activeTab.entityId)
      return {
        entity:
          file?.filePath ??
          (ctx.project ? `Orca Diff (${ctx.project})` : (activeTab.label ?? 'Orca Diff')),
        entityType: file?.filePath ? 'file' : 'app',
        category: 'code reviewing',
        source: 'git-review',
        language: file?.language,
        ...ctx
      }
    }

    if (activeTab.contentType === 'check-details') {
      return {
        entity: ctx.project ? `Orca Checks (${ctx.project})` : (activeTab.label ?? 'Orca Checks'),
        entityType: 'app',
        category: 'debugging',
        source: 'git-review',
        ...ctx
      }
    }

    if (activeTab.contentType === 'git-graph') {
      return {
        entity: ctx.project ? `Orca Git Graph (${ctx.project})` : 'Orca Git Graph',
        entityType: 'app',
        category: 'browsing',
        source: 'git-review',
        ...ctx
      }
    }

    if (activeTab.contentType === 'simulator') {
      return {
        entity: ctx.project
          ? `Orca Simulator (${ctx.project})`
          : (activeTab.label ?? 'Orca Mobile Simulator'),
        entityType: 'app',
        category: 'manual testing',
        source: 'workspace',
        ...ctx
      }
    }

    if (activeTab.contentType === 'editor') {
      const file = state.openFiles.find((f) => f.id === activeTab.entityId)
      if (file) {
        return buildEditorFileEvent(file, ctx, options?.isRapidTabSwitching)
      }
    }
  }

  if (state.activeFileId) {
    const file = state.openFiles.find((f) => f.id === state.activeFileId)
    if (file) {
      return buildEditorFileEvent(file, ctx, options?.isRapidTabSwitching)
    }
  }

  if (ctx.projectFolder) {
    return {
      entity: ctx.project ? `Orca (${ctx.project})` : 'Orca',
      entityType: 'app',
      category: 'coding',
      source: 'workspace',
      ...ctx
    }
  }

  return null
}
