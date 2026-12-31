import { evaluateRuntimeStatusCompat } from '#shared/remote-runtime/protocol/protocol-compat'
import { getRuntimeEnvironmentStatus } from '../../runtime/environments/status/runtime-environment-status-probe'

async function readSkillRuntimeStatus(userDataPath: string, environmentId: string) {
  const status = await getRuntimeEnvironmentStatus(userDataPath, environmentId, 15_000)
  if (status.ok !== true) {
    throw new Error(status.error.message.trim() || `skill-runtime-status-${status.error.code}`)
  }
  return status.result
}

export async function getSkillRuntimeCapabilities(userDataPath: string, environmentId: string) {
  return (await readSkillRuntimeStatus(userDataPath, environmentId)).capabilities ?? []
}

/** Asked before a skill request, so the answer is "update that machine" and not a failed request. */
export async function isSkillRuntimeTooOld(
  userDataPath: string,
  environmentId: string
): Promise<boolean> {
  const compat = evaluateRuntimeStatusCompat(
    await readSkillRuntimeStatus(userDataPath, environmentId)
  )
  return compat.kind === 'blocked' && compat.reason === 'server-too-old'
}
