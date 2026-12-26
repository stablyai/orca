import { defineMethod } from '../../core'
import { FILE_REPLACE_WITH_UPLOAD_METHOD } from '../../../../../shared/file-write/file-bytes-write'
import {
  FileCommitUpload,
  FileReplaceWithUpload,
  FileCopy,
  FileDelete,
  FileMutationOpen,
  FileRename,
  FileWrite,
  FileFormatText,
  FileWriteIfUnchanged,
  FileWriteBase64,
  FileWriteBase64Chunk
} from '../../../../../shared/rpc-contract/filesystem/files-mutation-params'

type SshMutationParams = {
  expectedExecutionHostId?: string
  expectedSshTargetId?: string
  expectedSshConnectionGeneration?: number
}

function sshMutationArguments(
  params: SshMutationParams
): [expectedGeneration?: number, expectedTargetId?: string, expectedExecutionHostId?: string] {
  if (
    params.expectedExecutionHostId === undefined &&
    params.expectedSshTargetId === undefined &&
    params.expectedSshConnectionGeneration === undefined
  ) {
    return []
  }
  return [
    params.expectedSshConnectionGeneration,
    params.expectedSshTargetId,
    params.expectedExecutionHostId
  ]
}

export const FILE_MUTATION_METHODS = [
  defineMethod({
    name: 'files.formatText',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: FileFormatText,
    handler: async (params, { runtime }) =>
      runtime.formatFileExplorerText(
        params.worktree,
        params.relativePath,
        params.content,
        ...sshMutationArguments(params)
      )
  }),
  defineMethod({
    name: 'files.write',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: FileWrite,
    handler: async (params, { runtime, callerScope }) => {
      const [generation, targetId, hostId] = sshMutationArguments(params)
      return runtime.writeFileExplorerFile(
        params.worktree,
        params.relativePath,
        params.content,
        generation,
        targetId,
        hostId,
        undefined,
        callerScope?.kind === 'bot-share'
      )
    }
  }),
  defineMethod({
    name: 'files.writeIfUnchanged',
    permission: 'workspace',
    share: 'not-shared',
    // Phone edits of workspace files; the host's disk precondition refuses a save over a newer desktop change.
    callers: {
      phone: 'execution-host',
      phoneTaskFiles: true,
      teammate: { class: 'scoped', hostWindow: 'none' }
    },
    params: FileWriteIfUnchanged,
    handler: async (params, { runtime, callerScope }) =>
      runtime.writeFileExplorerFile(
        params.worktree,
        params.relativePath,
        params.content,
        params.expectedSshConnectionGeneration,
        params.expectedSshTargetId,
        params.expectedExecutionHostId,
        params.diskPrecondition,
        callerScope?.kind === 'bot-share'
      )
  }),
  defineMethod({
    name: 'files.writeBase64',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: FileWriteBase64,
    handler: async (params, { runtime }) =>
      runtime.writeFileExplorerFileBase64(
        params.worktree,
        params.relativePath,
        params.contentBase64,
        ...sshMutationArguments(params)
      )
  }),
  defineMethod({
    name: 'files.writeBase64Chunk',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: FileWriteBase64Chunk,
    handler: async (params, { runtime }) => {
      const [generation, targetId, hostId] = sshMutationArguments(params)
      return runtime.writeFileExplorerFileBase64Chunk(
        params.worktree,
        params.relativePath,
        params.contentBase64,
        params.append === true,
        generation,
        targetId,
        hostId,
        params.createMode
      )
    }
  }),
  defineMethod({
    name: 'files.createFile',
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'execution-host',
      phoneTaskFiles: true,
      teammate: { class: 'scoped', hostWindow: 'none' }
    },
    params: FileMutationOpen,
    handler: async (params, { runtime }) =>
      runtime.createFileExplorerFile(
        params.worktree,
        params.relativePath,
        ...sshMutationArguments(params)
      )
  }),
  defineMethod({
    name: 'files.createDir',
    permission: 'workspace',
    share: 'not-shared',
    // New Folder in the phone's Files browser; gated on files.mobile-explorer-mutations.v1.
    callers: {
      phone: 'execution-host',
      phoneTaskFiles: true,
      teammate: { class: 'scoped', hostWindow: 'none' }
    },
    params: FileMutationOpen,
    handler: async (params, { runtime }) =>
      runtime.createFileExplorerDir(
        params.worktree,
        params.relativePath,
        ...sshMutationArguments(params)
      )
  }),
  defineMethod({
    name: 'files.createDirNoClobber',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: FileMutationOpen,
    handler: async (params, { runtime }) =>
      runtime.createFileExplorerDirNoClobber(
        params.worktree,
        params.relativePath,
        ...sshMutationArguments(params)
      )
  }),
  defineMethod({
    name: 'files.commitUpload',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: FileCommitUpload,
    handler: async (params, { runtime }) =>
      runtime.commitFileExplorerUpload(
        params.worktree,
        params.tempRelativePath,
        params.finalRelativePath,
        ...sshMutationArguments(params)
      )
  }),
  defineMethod({
    name: FILE_REPLACE_WITH_UPLOAD_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: FileReplaceWithUpload,
    handler: async (params, { runtime }) =>
      runtime.replaceFileExplorerFileWithUpload(
        params.worktree,
        params.tempRelativePath,
        params.finalRelativePath,
        params.bytesPrecondition,
        ...sshMutationArguments(params)
      )
  }),
  defineMethod({
    name: 'files.rename',
    permission: 'workspace',
    share: 'not-shared',
    // Rename in the phone's Files browser; never overwrites; gated on files.mobile-explorer-mutations.v1.
    callers: {
      phone: 'execution-host',
      phoneTaskFiles: true,
      teammate: { class: 'scoped', hostWindow: 'none' }
    },
    params: FileRename,
    handler: async (params, { runtime }) =>
      runtime.renameFileExplorerPath(
        params.worktree,
        params.oldRelativePath,
        params.newRelativePath,
        ...sshMutationArguments(params)
      )
  }),
  defineMethod({
    name: 'files.copy',
    permission: 'workspace',
    share: 'not-shared',
    // Duplicate in the phone's Files browser; never overwrites; gated on files.mobile-explorer-mutations.v1.
    callers: {
      phone: 'execution-host',
      phoneTaskFiles: true,
      teammate: { class: 'scoped', hostWindow: 'none' }
    },
    params: FileCopy,
    handler: async (params, { runtime }) =>
      runtime.copyFileExplorerPath(
        params.worktree,
        params.sourceRelativePath,
        params.destinationRelativePath,
        ...sshMutationArguments(params)
      )
  }),
  defineMethod({
    name: 'files.delete',
    permission: 'workspace',
    share: 'not-shared',
    // Delete in the phone's Files browser, which is permanent; gated on files.mobile-explorer-mutations.v1.
    callers: {
      phone: 'execution-host',
      phoneTaskFiles: true,
      teammate: { class: 'scoped', hostWindow: 'none' }
    },
    params: FileDelete,
    handler: async (params, { runtime }) =>
      runtime.deleteFileExplorerPath(
        params.worktree,
        params.relativePath,
        params.recursive,
        ...sshMutationArguments(params)
      )
  })
]
