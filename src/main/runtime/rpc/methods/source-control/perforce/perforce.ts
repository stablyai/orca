import { defineMethod } from '../../../core'
import { PERFORCE_METHOD_ACCESS } from './perforce-method-access'
import {
  PerforceChangelist,
  PerforceChangelistFiles,
  PerforceCopy,
  PerforceCopyUp,
  PerforceCreateChangelist,
  PerforceDiscard,
  PerforceEditDescription,
  PerforceFile,
  PerforceFiles,
  PerforceGenerateDescription,
  PerforceHistory,
  PerforceMoveToChangelist,
  PerforceProject,
  PerforceRemoveCopy,
  PerforceShelvedFiles,
  PerforceStatus,
  PerforceSubmit,
  PerforceUnshelveFrom,
  PerforceWorktree
} from '../../../../../../shared/rpc-contract/source-control/perforce-params'

// Workspace methods are entries of the shared operation table, run where the workspace lives; copy
// methods act on a Perforce folder project and its copies on this host.
export const PERFORCE_METHODS = [
  defineMethod({
    name: 'perforce.detect',
    ...PERFORCE_METHOD_ACCESS,
    params: PerforceWorktree,
    handler: (params, { runtime }) =>
      runtime.runPerforceOperation(params.worktree, 'detect', params)
  }),
  defineMethod({
    name: 'perforce.info',
    ...PERFORCE_METHOD_ACCESS,
    params: PerforceWorktree,
    handler: (params, { runtime }) => runtime.runPerforceOperation(params.worktree, 'info', params)
  }),
  defineMethod({
    name: 'perforce.status',
    ...PERFORCE_METHOD_ACCESS,
    params: PerforceStatus,
    handler: (params, { runtime }) =>
      runtime.runPerforceOperation(params.worktree, 'status', params)
  }),
  defineMethod({
    name: 'perforce.history',
    ...PERFORCE_METHOD_ACCESS,
    params: PerforceHistory,
    handler: (params, { runtime }) =>
      runtime.runPerforceOperation(params.worktree, 'history', params)
  }),
  defineMethod({
    name: 'perforce.diff',
    ...PERFORCE_METHOD_ACCESS,
    params: PerforceFile,
    handler: (params, { runtime }) => runtime.runPerforceOperation(params.worktree, 'diff', params)
  }),
  defineMethod({
    name: 'perforce.diffText',
    ...PERFORCE_METHOD_ACCESS,
    params: PerforceFiles,
    handler: (params, { runtime }) =>
      runtime.runPerforceOperation(params.worktree, 'diffText', params)
  }),
  defineMethod({
    name: 'perforce.isReadOnlyFile',
    ...PERFORCE_METHOD_ACCESS,
    params: PerforceFile,
    handler: (params, { runtime }) =>
      runtime.runPerforceOperation(params.worktree, 'isReadOnlyFile', params)
  }),
  defineMethod({
    name: 'perforce.checkoutIfReadOnly',
    ...PERFORCE_METHOD_ACCESS,
    params: PerforceFile,
    handler: (params, { runtime }) =>
      runtime.runPerforceOperation(params.worktree, 'checkoutIfReadOnly', params)
  }),
  defineMethod({
    name: 'perforce.open',
    ...PERFORCE_METHOD_ACCESS,
    params: PerforceFiles,
    handler: (params, { runtime }) => runtime.runPerforceOperation(params.worktree, 'open', params)
  }),
  defineMethod({
    name: 'perforce.edit',
    ...PERFORCE_METHOD_ACCESS,
    params: PerforceFiles,
    handler: (params, { runtime }) => runtime.runPerforceOperation(params.worktree, 'edit', params)
  }),
  defineMethod({
    name: 'perforce.close',
    ...PERFORCE_METHOD_ACCESS,
    params: PerforceFiles,
    handler: (params, { runtime }) => runtime.runPerforceOperation(params.worktree, 'close', params)
  }),
  defineMethod({
    name: 'perforce.discard',
    ...PERFORCE_METHOD_ACCESS,
    params: PerforceDiscard,
    handler: (params, { runtime }) =>
      runtime.runPerforceOperation(params.worktree, 'discard', params)
  }),
  defineMethod({
    name: 'perforce.submit',
    ...PERFORCE_METHOD_ACCESS,
    params: PerforceSubmit,
    handler: (params, { runtime }) =>
      runtime.runPerforceOperation(params.worktree, 'submit', params)
  }),
  defineMethod({
    name: 'perforce.sync',
    ...PERFORCE_METHOD_ACCESS,
    params: PerforceWorktree,
    handler: (params, { runtime }) => runtime.runPerforceOperation(params.worktree, 'sync', params)
  }),
  defineMethod({
    name: 'perforce.shelve',
    ...PERFORCE_METHOD_ACCESS,
    params: PerforceChangelist,
    handler: (params, { runtime }) =>
      runtime.runPerforceOperation(params.worktree, 'shelve', params)
  }),
  defineMethod({
    name: 'perforce.unshelve',
    ...PERFORCE_METHOD_ACCESS,
    params: PerforceChangelist,
    handler: (params, { runtime }) =>
      runtime.runPerforceOperation(params.worktree, 'unshelve', params)
  }),
  defineMethod({
    name: 'perforce.unshelveFrom',
    ...PERFORCE_METHOD_ACCESS,
    params: PerforceUnshelveFrom,
    handler: (params, { runtime }) =>
      runtime.runPerforceOperation(params.worktree, 'unshelveFrom', params)
  }),
  defineMethod({
    name: 'perforce.shelveAndRevertFiles',
    ...PERFORCE_METHOD_ACCESS,
    params: PerforceChangelistFiles,
    handler: (params, { runtime }) =>
      runtime.runPerforceOperation(params.worktree, 'shelveAndRevertFiles', params)
  }),
  defineMethod({
    name: 'perforce.unshelveFiles',
    ...PERFORCE_METHOD_ACCESS,
    params: PerforceShelvedFiles,
    handler: (params, { runtime }) =>
      runtime.runPerforceOperation(params.worktree, 'unshelveFiles', params)
  }),
  defineMethod({
    name: 'perforce.deleteShelf',
    ...PERFORCE_METHOD_ACCESS,
    params: PerforceChangelist,
    handler: (params, { runtime }) =>
      runtime.runPerforceOperation(params.worktree, 'deleteShelf', params)
  }),
  defineMethod({
    name: 'perforce.deleteChangelistWithFiles',
    ...PERFORCE_METHOD_ACCESS,
    params: PerforceChangelist,
    handler: (params, { runtime }) =>
      runtime.runPerforceOperation(params.worktree, 'deleteChangelistWithFiles', params)
  }),
  defineMethod({
    name: 'perforce.createChangelist',
    ...PERFORCE_METHOD_ACCESS,
    params: PerforceCreateChangelist,
    handler: (params, { runtime }) =>
      runtime.runPerforceOperation(params.worktree, 'createChangelist', params)
  }),
  defineMethod({
    name: 'perforce.editDescription',
    ...PERFORCE_METHOD_ACCESS,
    params: PerforceEditDescription,
    handler: (params, { runtime }) =>
      runtime.runPerforceOperation(params.worktree, 'editDescription', params)
  }),
  defineMethod({
    name: 'perforce.moveToChangelist',
    ...PERFORCE_METHOD_ACCESS,
    params: PerforceMoveToChangelist,
    handler: (params, { runtime }) =>
      runtime.runPerforceOperation(params.worktree, 'moveToChangelist', params)
  }),
  defineMethod({
    name: 'perforce.deleteChangelist',
    ...PERFORCE_METHOD_ACCESS,
    params: PerforceChangelist,
    handler: (params, { runtime }) =>
      runtime.runPerforceOperation(params.worktree, 'deleteChangelist', params)
  }),
  defineMethod({
    name: 'perforce.generateDescription',
    ...PERFORCE_METHOD_ACCESS,
    params: PerforceGenerateDescription,
    handler: (params, { runtime }) => runtime.generatePerforceDescription(params.worktree, params)
  }),
  defineMethod({
    name: 'perforce.copyReadiness',
    ...PERFORCE_METHOD_ACCESS,
    params: PerforceProject,
    handler: (params, { runtime }) =>
      runtime.runPerforceCopyOperation(params.repo, 'copyReadiness', params)
  }),
  defineMethod({
    name: 'perforce.listCopyStreams',
    ...PERFORCE_METHOD_ACCESS,
    params: PerforceProject,
    handler: (params, { runtime }) =>
      runtime.runPerforceCopyOperation(params.repo, 'listCopyStreams', params)
  }),
  defineMethod({
    name: 'perforce.detectProject',
    ...PERFORCE_METHOD_ACCESS,
    params: PerforceProject,
    handler: (params, { runtime }) =>
      runtime.runPerforceCopyOperation(params.repo, 'detectProject', params)
  }),
  defineMethod({
    name: 'perforce.syncCopies',
    ...PERFORCE_METHOD_ACCESS,
    params: PerforceProject,
    handler: (params, { runtime }) =>
      runtime.runPerforceCopyOperation(params.repo, 'syncCopies', params)
  }),
  defineMethod({
    name: 'perforce.previewCopyRemoval',
    ...PERFORCE_METHOD_ACCESS,
    params: PerforceCopy,
    handler: (params, { runtime }) =>
      runtime.runPerforceCopyOperation(params.repo, 'previewCopyRemoval', params)
  }),
  defineMethod({
    name: 'perforce.removeCopy',
    ...PERFORCE_METHOD_ACCESS,
    params: PerforceRemoveCopy,
    handler: (params, { runtime }) =>
      runtime.runPerforceCopyOperation(params.repo, 'removeCopy', params)
  }),
  defineMethod({
    name: 'perforce.previewCopyUp',
    ...PERFORCE_METHOD_ACCESS,
    params: PerforceCopy,
    handler: (params, { runtime }) =>
      runtime.runPerforceCopyOperation(params.repo, 'previewCopyUp', params)
  }),
  defineMethod({
    name: 'perforce.copyUp',
    ...PERFORCE_METHOD_ACCESS,
    params: PerforceCopyUp,
    handler: (params, { runtime }) =>
      runtime.runPerforceCopyOperation(params.repo, 'copyUp', params)
  })
]
