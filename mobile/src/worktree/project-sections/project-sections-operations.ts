import * as z from 'zod'
import { MOBILE_PROJECT_SECTIONS_METHOD } from '../../../../src/shared/sidebar-list/catalog/mobile-project-sections-contract'
import {
  ProjectGroupSchema,
  ProjectSectionCatalogSchema,
  type ServedProjectSections
} from '../../../../src/shared/sidebar-list/catalog/project-section-catalog-schema'
import { salvagingArray } from '../../../../src/shared/validation/zod-salvage'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  bindDeferredRpcOperation,
  defineRpcOperation,
  runRpcOperation
} from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import { isMobileMethodUnavailableError } from '../../transport/rpc/mobile-method-unavailable'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'

const reorderProject = defineRpcOperation({
  name: 'mobileRelay.reorderProject',
  method: 'mobileRelay.reorderProject',
  acceptance: 'success-result-or-skip',
  barrier: 'on-settle',
  read: rpcResultVariant('project-order', z.object({ applied: z.boolean() }))
})

export async function moveProject(client: RpcClient, id: string, expected: string, delta: 1 | -1) {
  if (client.getState() !== 'connected') {
    return false
  }
  const result = await runRpcOperation(client, reorderProject, { id, expected, delta })
  return result.accepted && result.value.applied
}

export const projectSectionsRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'mobileRelay.projectSections-or-skip',
    method: MOBILE_PROJECT_SECTIONS_METHOD,
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'project-sections',
      z
        .object({ catalog: ProjectSectionCatalogSchema.nullable() })
        .transform(({ catalog }) => catalog)
    )
  })
)

export const hostProjectGroupsRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'projectGroup.host-groups-or-skip',
    method: 'projectGroup.list',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'project-groups',
      z.object({ groups: salvagingArray(ProjectGroupSchema) }).transform(({ groups }) => groups)
    )
  })
)

// Older hosts return null; transient failure retains grouping so a lost reply cannot regroup the list.
export function readServedProjectSections(
  reply: RpcResponse | null
): { kind: 'answered'; value: ServedProjectSections | null } | { kind: 'kept' } {
  if (!reply) {
    return { kind: 'kept' }
  }
  if (!reply.ok) {
    return isMobileMethodUnavailableError(reply.error.code, reply.error.message)
      ? { kind: 'answered', value: null }
      : { kind: 'kept' }
  }
  try {
    const verdict = projectSectionsRead.interpret(reply)
    return verdict.accepted ? { kind: 'answered', value: verdict.value } : { kind: 'kept' }
  } catch {
    return { kind: 'kept' }
  }
}
