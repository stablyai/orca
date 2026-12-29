import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { defineMethod } from '../../core'
import { remoteFileContentBudget } from './files-remote-content-budget'
import {
  TerminalArtifactFile,
  TerminalArtifactFileChunk,
  TerminalArtifactFileRead,
  TerminalArtifactFileWrite
} from '../../../../../shared/rpc-contract/filesystem/files-terminal-artifact-params'

export const FILE_TERMINAL_ARTIFACT_METHODS = [
  defineMethod({
    name: 'files.readTerminalArtifact',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TerminalArtifactFileRead,
    handler: async (params, { runtime, clientId }) =>
      runtime.readTerminalArtifactFile(
        params.worktree,
        params.grantId,
        params.absolutePath,
        clientId,
        params.forSave
      )
  }),
  defineMethod({
    name: 'files.readTerminalArtifactPreview',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TerminalArtifactFile,
    handler: async (
      params,
      { runtime, clientId, clientKind, requestId }
    ): Promise<RpcResultByMethod['files.readTerminalArtifactPreview']> => {
      const budget = remoteFileContentBudget(clientKind, requestId)
      return budget === undefined
        ? runtime.readTerminalArtifactPreview(
            params.worktree,
            params.grantId,
            params.absolutePath,
            clientId
          )
        : runtime.readTerminalArtifactPreview(
            params.worktree,
            params.grantId,
            params.absolutePath,
            clientId,
            budget
          )
    }
  }),
  defineMethod({
    name: 'files.statTerminalArtifact',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TerminalArtifactFile,
    handler: async (
      params,
      { runtime, clientId }
    ): Promise<RpcResultByMethod['files.statTerminalArtifact']> =>
      runtime.statTerminalArtifact(params.worktree, params.grantId, params.absolutePath, clientId)
  }),
  defineMethod({
    name: 'files.readTerminalArtifactChunk',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TerminalArtifactFileChunk,
    handler: async (params, { runtime, clientId }) =>
      runtime.readTerminalArtifactChunk(
        params.worktree,
        params.grantId,
        params.absolutePath,
        params.offset,
        params.length,
        clientId
      )
  }),
  defineMethod({
    name: 'files.writeTerminalArtifact',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TerminalArtifactFileWrite,
    handler: async (params, { runtime, clientId }) =>
      runtime.writeTerminalArtifactFile(
        params.worktree,
        params.grantId,
        params.absolutePath,
        params.content,
        clientId
      )
  })
]
