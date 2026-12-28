import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import {
  SKILL_BUNDLE_INSTALL_CAPABILITY,
  SKILL_INSTALL_CAPABILITY,
  SKILL_INSTALL_UPDATE_REQUIRED_MESSAGE
} from '#shared/skills/capabilities/skill-install-capability'
import type {
  SkillBundleInstallProgress,
  SkillBundleInstallRequest,
  SkillBundleInstallResult
} from '#shared/skills/installation/skill-bundle-install-contract'
import type {
  SkillInstallDestination,
  SkillInstallRequest
} from '#shared/skills/installation/skill-install-contract'
import type { SkillCloudDownloadGrant } from '#shared/skills/sharing/skill-cloud-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { takingOverSkills } from '../host-takeover/known-skill-digests'
import { installHandingOverSkillReceipts } from '../host-takeover/wsl-host-skill-takeover'
import { skillInstallFailureFromError } from '../install/skill-install-operation-error'
import { throwIfSkillTransferCancelled } from '../runtime-transfer/skill-transfer-rpc-retry'
import { getSkillRuntimeCapabilities } from '../runtime-transfer/skill-runtime-capability'
import { recordSkillCapabilityAbsence } from '../observability/skill-operation-observability'
import {
  installSkillBundleOnRemoteRuntime,
  installSkillOnRemoteRuntime
} from '../runtime-transfer/skill-remote-installation'

export type SkillCloudGrantInstallInput = {
  operationId: string
  environmentId?: string
  destination: SkillInstallDestination
  providers?: string[]
  conflictResolution?: 'replace-unmodified' | 'replace-and-discard-local' | 'cancel'
}

export type SkillBundleCloudGrantInstallInput = {
  operationId: string
  environmentId?: string
  selectedSkillIds: string[]
  destination: SkillInstallDestination
  providers?: string[]
  conflictDecisions?: SkillBundleInstallRequest['conflictDecisions']
}

function bundleFailureResult(
  grant: SkillCloudDownloadGrant,
  request: SkillBundleInstallRequest,
  failure: NonNullable<ReturnType<typeof skillInstallFailureFromError>>
): SkillBundleInstallResult {
  const manifest = grant.version.manifest
  if (!('skills' in manifest)) {
    throw new Error('skill-bundle-cloud-manifest-required')
  }
  const selectedSkillIds = new Set(request.selectedSkillIds)
  return {
    operationId: request.operationId,
    packageId: request.package.packageId,
    versionId: request.package.versionId,
    bundleDigest: request.package.bundleDigest,
    status: failure.category === 'cancelled' ? 'cancelled' : 'failed',
    skills: manifest.skills
      .filter((skill) => selectedSkillIds.has(skill.id))
      .map((skill) => ({
        skillId: skill.id,
        name: skill.name,
        digest: skill.digest,
        status: failure.category === 'cancelled' ? ('cancelled' as const) : ('failed' as const),
        placements: [],
        errorCategory: failure.code,
        failure
      }))
  }
}

export async function installSkillBundleCloudGrant(
  runtime: OrcaRuntimeService,
  grant: SkillCloudDownloadGrant,
  input: SkillBundleCloudGrantInstallInput,
  signal?: AbortSignal,
  onProgress?: (progress: SkillBundleInstallProgress) => void
) {
  const manifest = grant.version.manifest
  if (!('skills' in manifest)) {
    throw new Error('skill-bundle-cloud-manifest-required')
  }
  // Late host cancellation must never address a retry with the same desktop ID.
  const request: SkillBundleInstallRequest = {
    operationId: input.environmentId ? randomUUID() : input.operationId,
    package: {
      packageId: grant.version.packageId,
      versionId: grant.version.versionId,
      bundleDigest: manifest.bundleDigest,
      archiveSha256: grant.version.archiveSha256,
      compressedBytes: grant.version.compressedBytes
    },
    selectedSkillIds: input.selectedSkillIds,
    ingress: { kind: 'download-grant', ...grant.grant },
    destination: input.destination,
    ...(input.providers ? { providers: input.providers } : {}),
    conflictDecisions: input.conflictDecisions ?? []
  }
  const { environmentId } = input
  try {
    if (!environmentId) {
      return {
        status: 'ok' as const,
        value: await runtime.installSharedSkillBundleRequest(request, signal, onProgress)
      }
    }
    const userDataPath = getAppEnvironment().getPath('userData')
    const capabilities = await getSkillRuntimeCapabilities(userDataPath, environmentId)
    throwIfSkillTransferCancelled(signal)
    if (!capabilities.includes(SKILL_BUNDLE_INSTALL_CAPABILITY)) {
      recordSkillCapabilityAbsence({
        capability: SKILL_BUNDLE_INSTALL_CAPABILITY,
        destination: 'remote-runtime'
      })
      return { status: 'unsupported' as const, message: SKILL_INSTALL_UPDATE_REQUIRED_MESSAGE }
    }
    const skills = {
      stateDirectory: join(userDataPath, 'skill-installs'),
      environmentId,
      scope: request.destination.scope,
      names: manifest.skills
        .filter((skill) => request.selectedSkillIds.includes(skill.id))
        .map((skill) => skill.name)
    }
    const handedOver = await takingOverSkills(skills, request, capabilities)
    throwIfSkillTransferCancelled(signal)
    return {
      status: 'ok' as const,
      value: await installHandingOverSkillReceipts(
        { ...skills, operationId: request.operationId },
        () =>
          installSkillBundleOnRemoteRuntime({
            userDataPath,
            environmentId,
            request: handedOver,
            capabilities,
            requireHttps: getAppEnvironment().isPackaged(),
            signal,
            onProgress
          })
      )
    }
  } catch (error) {
    const failure = skillInstallFailureFromError(error)
    if (failure?.category === 'compatibility') {
      return { status: 'unsupported' as const, message: SKILL_INSTALL_UPDATE_REQUIRED_MESSAGE }
    }
    if (!failure) {
      throw error
    }
    return { status: 'ok' as const, value: bundleFailureResult(grant, request, failure) }
  }
}

export async function installSkillCloudGrant(
  runtime: OrcaRuntimeService,
  grant: SkillCloudDownloadGrant,
  input: SkillCloudGrantInstallInput,
  signal?: AbortSignal
) {
  const request: SkillInstallRequest = {
    operationId: input.environmentId ? randomUUID() : input.operationId,
    package: {
      packageId: grant.version.packageId,
      versionId: grant.version.versionId,
      packageDigest: grant.version.packageDigest,
      archiveSha256: grant.version.archiveSha256,
      compressedBytes: grant.version.compressedBytes
    },
    ingress: {
      kind: 'download-grant',
      url: grant.grant.url,
      expiresAt: grant.grant.expiresAt
    },
    destination: input.destination,
    ...(input.providers ? { providers: input.providers } : {}),
    conflictResolution: input.conflictResolution
  }
  const { environmentId } = input
  try {
    if (!environmentId) {
      return {
        status: 'ok' as const,
        value: await runtime.installSharedSkillRequest(request, signal)
      }
    }
    const userDataPath = getAppEnvironment().getPath('userData')
    const capabilities = await getSkillRuntimeCapabilities(userDataPath, environmentId)
    throwIfSkillTransferCancelled(signal)
    if (!capabilities.includes(SKILL_INSTALL_CAPABILITY)) {
      recordSkillCapabilityAbsence({
        capability: SKILL_INSTALL_CAPABILITY,
        destination: 'remote-runtime'
      })
      return { status: 'unsupported' as const, message: SKILL_INSTALL_UPDATE_REQUIRED_MESSAGE }
    }
    const skills = {
      stateDirectory: join(userDataPath, 'skill-installs'),
      environmentId,
      scope: request.destination.scope,
      names: [grant.version.name]
    }
    const handedOver = await takingOverSkills(skills, request, capabilities)
    throwIfSkillTransferCancelled(signal)
    return {
      status: 'ok' as const,
      value: await installHandingOverSkillReceipts(
        { ...skills, operationId: request.operationId },
        () =>
          installSkillOnRemoteRuntime({
            userDataPath,
            environmentId,
            request: handedOver,
            capabilities,
            requireHttps: getAppEnvironment().isPackaged(),
            signal
          })
      )
    }
  } catch (error) {
    const failure = skillInstallFailureFromError(error)
    if (failure?.category === 'compatibility') {
      return { status: 'unsupported' as const, message: SKILL_INSTALL_UPDATE_REQUIRED_MESSAGE }
    }
    if (!failure) {
      throw error
    }
    return {
      status: 'ok' as const,
      value: {
        operationId: request.operationId,
        status: failure.category === 'cancelled' ? ('cancelled' as const) : ('failed' as const),
        name: grant.version.name,
        packageDigest: request.package.packageDigest,
        placements: [],
        errorCategory: failure.code,
        failure
      }
    }
  }
}
