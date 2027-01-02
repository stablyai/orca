import { defineMethod } from '../../core'
import {
  PermissionAnswerParams,
  PermissionListParams
} from '#shared/rpc-contract/agent-conversation-params'
import type {
  PermissionAnswerResult,
  PermissionListResult
} from '#shared/agent-conversations/agent-owner-control-contracts'
import { permissionAnswer, permissionList } from '../../../agent-conversations/agent-owner-control'

/** Never a paired device: each handler also checks for the local socket and the owner's key. */
const OWNER_ONLY = {
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' }
} as const

export const AGENT_OWNER_CONTROL_METHODS = [
  defineMethod({
    name: 'permission.list',
    ...OWNER_ONLY,
    params: PermissionListParams,
    handler: async (params, ctx): Promise<PermissionListResult> => permissionList(ctx, params)
  }),
  defineMethod({
    name: 'permission.answer',
    ...OWNER_ONLY,
    params: PermissionAnswerParams,
    handler: async (params, ctx): Promise<PermissionAnswerResult> => permissionAnswer(ctx, params)
  })
]
