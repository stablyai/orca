import { openFileInBrowserTab } from './file-preview'
import { resolveWorkspaceDocAddressTarget } from './workspace-doc-address-input'
import { selectWorkspaceSurface } from '../../workspace/activation/workspace-surface-reveal'
import { useAppStore } from '@/store/index'

export function openHtmlFilePreview(params: {
  filePath: string
  hash?: string
  worktreeId: string
  targetGroupId: string
  placementFixed?: boolean
}): void {
  const state = useAppStore.getState()
  const target = resolveWorkspaceDocAddressTarget(state, params.worktreeId, params.filePath)
  if (target.status === 'unsupported') {
    throw new Error(target.message)
  }
  const worktreeId =
    target.status === 'workspace-doc' ? target.docLocation.worktreeId : params.worktreeId
  if (state.activeWorktreeId !== worktreeId) {
    selectWorkspaceSurface(state, worktreeId)
  }
  const plan = openFileInBrowserTab({
    filePath: params.filePath,
    ...(params.hash ? { hash: params.hash } : {}),
    worktreeId,
    ...(worktreeId === params.worktreeId
      ? { targetGroupId: params.targetGroupId, placementFixed: params.placementFixed }
      : {})
  })
  if (plan.status === 'unsupported') {
    throw new Error(plan.message)
  }
}
