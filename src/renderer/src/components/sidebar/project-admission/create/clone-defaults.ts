import { isRuntimePathAbsolute } from '#shared/file-access/cross-platform-path'
import { readCloneParentFolder } from './clone-parent-memory'

function getDefaultCloneParent(workspaceDir: string): string {
  // Why: a per-project setting like `.orca/worktrees` is relative, and a clone needs an absolute parent.
  if (!workspaceDir || !isRuntimePathAbsolute(workspaceDir)) {
    return ''
  }

  const trimmed = workspaceDir.replace(/[\\/]+$/, '')
  if (!trimmed) {
    return workspaceDir
  }

  const separatorIndex = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  const lastSegment = separatorIndex === -1 ? trimmed : trimmed.slice(separatorIndex + 1)

  if (lastSegment !== 'workspaces') {
    return workspaceDir
  }

  // Place clones beside Orca’s default workspaces tree.
  const parent = separatorIndex === -1 ? '' : trimmed.slice(0, separatorIndex)
  if (parent === '' && trimmed.startsWith('/')) {
    return '/'
  }
  if (/^[A-Za-z]:$/.test(parent)) {
    return `${parent}${trimmed[separatorIndex]}`
  }
  return parent
}

export function getCloneDestinationAutoFill({
  step,
  cloneDestination,
  activeRuntimeEnvironmentId,
  workspaceDir,
  cloneStepAutoFilled
}: {
  step: string
  cloneDestination: string
  activeRuntimeEnvironmentId: string | null | undefined
  workspaceDir: string | null | undefined
  cloneStepAutoFilled: boolean
}): { destination: string } | null {
  if (step !== 'clone' || cloneStepAutoFilled || cloneDestination) {
    return null
  }
  if (activeRuntimeEnvironmentId?.trim()) {
    return null
  }
  const destination = readCloneParentFolder() || getDefaultCloneParent(workspaceDir ?? '')
  return destination ? { destination } : null
}
