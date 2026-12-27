import {
  SKILL_BUNDLE_INSTALL_CAPABILITY,
  SKILL_INSTALL_CANCEL_CAPABILITY,
  SKILL_INSTALL_CAPABILITY,
  SKILL_MANAGEMENT_CAPABILITY
} from '../../../shared/skills/capabilities/skill-install-capability'
import { getRuntimeEnvironmentStatus } from '../../runtime/environments/status/runtime-environment-status-probe'

export async function getSkillRuntimeCapabilities(userDataPath: string, environmentId: string) {
  const status = await getRuntimeEnvironmentStatus(userDataPath, environmentId, 15_000)
  if (status.ok !== true) {
    throw new Error(status.error.message.trim() || `skill-runtime-status-${status.error.code}`)
  }
  return status.result.capabilities ?? []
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

export async function supportsSkillRuntimeCancellation(
  userDataPath: string,
  environmentId: string
): Promise<boolean> {
  // Local cancellation can succeed even if the remote disappeared during the transfer.
  const capabilities = await getSkillRuntimeCapabilities(userDataPath, environmentId).catch(
    () => null
  )
  return capabilities?.includes(SKILL_INSTALL_CANCEL_CAPABILITY) === true
}

export async function supportsSkillRuntimeInstall(
  userDataPath: string,
  environmentId: string
): Promise<boolean> {
  const capabilities = await getSkillRuntimeCapabilities(userDataPath, environmentId)
  return capabilities.includes(SKILL_INSTALL_CAPABILITY)
}
