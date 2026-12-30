import { defineMethod } from '../../core'
import { ReferenceFind, ReferenceList } from '#shared/rpc-contract/references/reference-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

export const REFERENCE_METHODS = [
  defineMethod({
    name: 'reference.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ReferenceList,
    handler: (params, { runtime }): Promise<RpcResultByMethod['reference.list']> =>
      runtime.parts.catalog.listWorkspaceReferences(params.worktree, params.cwd)
  }),
  defineMethod({
    name: 'reference.find',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ReferenceFind,
    handler: (params, { runtime }): Promise<RpcResultByMethod['reference.find']> =>
      runtime.parts.catalog.findWorkspaceReferences(params)
  })
]
