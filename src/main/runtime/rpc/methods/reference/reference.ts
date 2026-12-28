import { defineMethod } from '../../core'
import { ReferenceFind, ReferenceList } from '#shared/rpc-contract/references/reference-params'

export const REFERENCE_METHODS = [
  defineMethod({
    name: 'reference.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ReferenceList,
    handler: (params, { runtime }) =>
      runtime.parts.catalog.listWorkspaceReferences(params.worktree, params.cwd)
  }),
  defineMethod({
    name: 'reference.find',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ReferenceFind,
    handler: (params, { runtime }) => runtime.parts.catalog.findWorkspaceReferences(params)
  })
]
