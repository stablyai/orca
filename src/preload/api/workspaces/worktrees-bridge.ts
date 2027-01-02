import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type {
  WorktreeBaseStatusEvent,
  WorktreeRemoteBranchConflictEvent
} from '#shared/worktree/base-refs/base-ref-drift-types'
import type { CreateWorktreeProgressEvent } from '#shared/worktree/create-types'
import type { GitStatusMetadataChangedEvent, WorktreeHeadIdentity } from '#shared/worktree/types'
import type { PreloadApi } from '../../api-types'
import type { WorktreeUnreadChange } from '#shared/worktree/metadata/worktree-unread-change'
import type { WorktreeDiffCommentsChange } from '#shared/worktree/metadata/worktree-diff-comments-change'
import type { WorkspaceMetadataSet } from '#shared/worktree/metadata/workspace-metadata-set'
import type { BranchAutoRenameAttemptEvent } from '#shared/worktree/branch-auto-rename-attempt'

export const worktreesApi = {
  listRetiredNames: (args) => ipcRenderer.invoke('worktrees:listRetiredNames', args),

  listDetected: (args) => ipcRenderer.invoke('worktrees:listDetected', args),

  listKnownForExecutionHost: (args) =>
    ipcRenderer.invoke('worktrees:listKnownForExecutionHost', args),

  listKnownForExecutionHosts: (args) =>
    ipcRenderer.invoke('worktrees:listKnownForExecutionHosts', args),

  listKnownLocal: (args) => ipcRenderer.invoke('worktrees:listKnownLocal', args),

  forgetRemovedForExecutionHost: (args) =>
    ipcRenderer.invoke('worktrees:forgetRemovedForExecutionHost', args),

  cancelListDetected: (args) => ipcRenderer.invoke('worktrees:cancelListDetected', args),

  scanStartingWslDistro: (args) => ipcRenderer.invoke('worktrees:scanStartingWslDistro', args),

  create: (args) => ipcRenderer.invoke('worktrees:create', args),

  adoptProvisionedRoot: (args) => ipcRenderer.invoke('worktrees:adoptProvisionedRoot', args),

  runApprovedSetup: (args) => ipcRenderer.invoke('worktrees:runApprovedSetup', args),

  runSetupBeforeChat: (args) => ipcRenderer.invoke('worktrees:runSetupBeforeChat', args),

  onCreateProgress: (callback: (data: CreateWorktreeProgressEvent) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: CreateWorktreeProgressEvent) =>
      callback(data)
    return subscribeToIpc('createWorktree:progress', listener)
  },

  prefetchCreateBase: (args) => ipcRenderer.invoke('worktrees:prefetchCreateBase', args),

  resolvePrBase: (args) => ipcRenderer.invoke('worktrees:resolvePrBase', args),

  resolveMrBase: (args) => ipcRenderer.invoke('worktrees:resolveMrBase', args),

  previewNestedRemoval: (args) => ipcRenderer.invoke('worktrees:previewNestedRemoval', args),

  sleep: (request) => ipcRenderer.invoke('worktrees:sleep', request),
  sleepReopened: (worktreeId) => ipcRenderer.invoke('worktrees:sleepReopened', worktreeId),
  resumeSleptPane: (pane, automatic) =>
    ipcRenderer.invoke('worktrees:resumeSleptPane', pane, automatic),
  retireStrandedSleepRecords: (args) =>
    ipcRenderer.invoke('worktrees:retireStrandedSleepRecords', args),

  remove: (args) => ipcRenderer.invoke('worktrees:remove', args),

  forgetLocal: (args) => ipcRenderer.invoke('worktrees:forgetLocal', args),

  forceDeletePreservedBranch: (args) =>
    ipcRenderer.invoke('worktrees:forceDeletePreservedBranch', args),

  updateMeta: (args) => ipcRenderer.invoke('worktrees:updateMeta', args),

  listLineage: (args) => ipcRenderer.invoke('worktrees:listLineage', args),

  updateLineage: (args) => ipcRenderer.invoke('worktrees:updateLineage', args),

  persistSortOrder: (args) => ipcRenderer.invoke('worktrees:persistSortOrder', args),

  getBranchRenameFailureOutput: (args) =>
    ipcRenderer.invoke('worktrees:getBranchRenameFailureOutput', args),

  getBranchAutoRenameRetryAvailability: (args) =>
    ipcRenderer.invoke('worktrees:getBranchAutoRenameRetryAvailability', args),

  retryBranchAutoRename: (args) => ipcRenderer.invoke('worktrees:retryBranchAutoRename', args),

  dismissBranchAutoRename: (args) => ipcRenderer.invoke('worktrees:dismissBranchAutoRename', args),

  waitBranchAutoRenameAttempt: (args) =>
    ipcRenderer.invoke('worktrees:waitBranchAutoRenameAttempt', args),

  onBranchAutoRenameAttempt: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, data: BranchAutoRenameAttemptEvent) =>
      callback(data)
    return subscribeToIpc('worktrees:branchAutoRenameAttempt', listener)
  },

  onChanged: (
    callback: (data: {
      repoId: string
      renamed?: { oldWorktreeId: string; newWorktreeId: string }
    }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: { repoId: string; renamed?: { oldWorktreeId: string; newWorktreeId: string } }
    ) => callback(data)
    return subscribeToIpc('worktrees:changed', listener)
  },

  onGitStatusMetadataChanged: (
    callback: (data: GitStatusMetadataChangedEvent) => void
  ): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: GitStatusMetadataChangedEvent) =>
      callback(data)
    return subscribeToIpc('worktrees:gitStatusMetadataChanged', listener)
  },

  onHeadIdentitiesChanged: (
    callback: (data: { repoId: string; identities: WorktreeHeadIdentity[] }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: { repoId: string; identities: WorktreeHeadIdentity[] }
    ) => callback(data)
    return subscribeToIpc('worktrees:headIdentitiesChanged', listener)
  },

  onMetadataSet: (callback: (set: WorkspaceMetadataSet) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, set: WorkspaceMetadataSet) => callback(set)
    return subscribeToIpc('worktrees:metadataSet', listener)
  },

  onUnreadChanged: (callback: (change: WorktreeUnreadChange) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, change: WorktreeUnreadChange) =>
      callback(change)
    return subscribeToIpc('worktrees:unreadChanged', listener)
  },

  onDiffCommentsChanged: (callback: (change: WorktreeDiffCommentsChange) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, change: WorktreeDiffCommentsChange) =>
      callback(change)
    return subscribeToIpc('worktrees:diffCommentsChanged', listener)
  },

  onBaseStatus: (callback: (data: WorktreeBaseStatusEvent) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: WorktreeBaseStatusEvent) =>
      callback(data)
    return subscribeToIpc('worktree:baseStatus', listener)
  },

  onRemoteBranchConflict: (
    callback: (data: WorktreeRemoteBranchConflictEvent) => void
  ): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: WorktreeRemoteBranchConflictEvent) =>
      callback(data)
    return subscribeToIpc('worktree:remoteBranchConflict', listener)
  }
} satisfies PreloadApi['worktrees']
