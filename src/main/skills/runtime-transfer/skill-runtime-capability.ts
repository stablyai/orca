import {
  SKILL_BUNDLE_INSTALL_CAPABILITY,
  SKILL_INSTALL_CAPABILITY,
  SKILL_MANAGEMENT_CAPABILITY
} from '#shared/skills/capabilities/skill-install-capability'
import { evaluateRuntimeStatusCompat } from '#shared/remote-runtime/protocol/protocol-compat'
import { getRuntimeEnvironmentStatus } from '../../runtime/environments/status/runtime-environment-status-probe'

export async function getSkillRuntimeCapabilities(userDataPath: string, environmentId: string) {
  const status = await getRuntimeEnvironmentStatus(userDataPath, environmentId, 15_000)
  if (status.ok !== true) {
    throw new Error(status.error.message.trim() || `skill-runtime-status-${status.error.code}`)
  }
  // A server that is too old is asked for nothing: callers then say it needs an update.
  const compat = evaluateRuntimeStatusCompat(status.result)
  return compat.kind === 'blocked' && compat.reason === 'server-too-old'
    ? []
    : (status.result.capabilities ?? [])
}

export async function supportsSkillRuntimeManagement(
  userDataPath: string,
  environmentId: string
): Promise<boolean> {
  const capabilities = await getSkillRuntimeCapabilities(userDataPath, environmentId)
  return capabilities.includes(SKILL_MANAGEMENT_CAPABILITY)
}

export async function supportsSkillRuntimeBundleInstall(
  userDataPath: string,
  environmentId: string
): Promise<boolean> {
  const capabilities = await getSkillRuntimeCapabilities(userDataPath, environmentId)
  return capabilities.includes(SKILL_BUNDLE_INSTALL_CAPABILITY)
}

export async function supportsSkillRuntimeInstall(
  userDataPath: string,
  environmentId: string
): Promise<boolean> {
  const capabilities = await getSkillRuntimeCapabilities(userDataPath, environmentId)
  return capabilities.includes(SKILL_INSTALL_CAPABILITY)
}
