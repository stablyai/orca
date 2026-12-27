import { z } from 'zod'
import {
  getOrcadSshDeployment,
  type KnownRuntimeEnvironment
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { getSshHostServerStatus } from '../../../ssh/host-server/ssh-host-server-status'
import { publishHostServerStatus } from './runtime-environment-managed-tunnel'

const TurnedOnSchema = lazyZodSchema(() =>
  z.object({ id: z.string(), updates: z.object({ enabled: z.literal(true) }) })
)
const DeletedSchema = lazyZodSchema(() => z.object({ id: z.string() }))

/** The user turned on or deleted an automation the move left off, so the note stops counting it. */
export function settleAutomationLeftDisabled(
  environment: Pick<KnownRuntimeEnvironment, 'id' | 'orcadDeployment'>,
  method: 'automation.update' | 'automation.delete',
  params: unknown
): void {
  const targetId = getOrcadSshDeployment(environment)?.sshTargetId
  const status = targetId ? getSshHostServerStatus(targetId) : undefined
  if (!targetId || status?.kind !== 'managed' || status.environmentId !== environment.id) {
    return
  }
  const schema = method === 'automation.update' ? TurnedOnSchema : DeletedSchema
  const settled = schema.safeParse(params).data?.id
  const { automationsLeftDisabled = [], ...others } = status
  const left = automationsLeftDisabled.filter((id) => id !== settled)
  if (left.length < automationsLeftDisabled.length) {
    publishHostServerStatus(targetId, {
      ...others,
      ...(left.length > 0 ? { automationsLeftDisabled: left } : {})
    })
  }
}
