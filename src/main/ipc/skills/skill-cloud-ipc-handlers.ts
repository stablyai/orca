import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { app, type IpcMainInvokeEvent } from 'electron'
import { z } from 'zod'
import { SKILL_INSTALL_UPDATE_REQUIRED_MESSAGE } from '#shared/skills/capabilities/skill-install-capability'
import type {
  SkillDiscoveryResult,
  SkillDiscoveryTargetSchema
} from '#shared/skills/discovery/skills'
import type {
  SkillCloudDownloadGrant,
  SkillCloudOperation
} from '#shared/skills/sharing/skill-cloud-contract'
import type { SkillBundleInstallResult } from '#shared/skills/installation/skill-bundle-install-contract'
import type {
  SkillInstallDestination,
  SkillInstallResult
} from '#shared/skills/installation/skill-install-contract'
import { SKILL_INSTALL_CANCELLED_FAILURE } from '#shared/skills/installation/skill-install-failure'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  installSkillBundleCloudGrant,
  installSkillCloudGrant
} from '../../skills/cloud/skill-cloud-grant-installation'
import { SkillRemoteInstallCancellation } from '../../skills/runtime-transfer/skill-remote-install-cancellation'
import { classifySkillCloudInstallTarget } from '../../skills/cloud/skill-cloud-install-target'
import { assertSkillCloudGrantVersion } from '../../skills/cloud/skill-cloud-grant-version'
import { SkillSharePreparationService } from '../../skills/sharing/skill-share-preparation'
import {
  supportsSkillRuntimeBundleInstall,
  supportsSkillRuntimeCancellation,
  supportsSkillRuntimeInstall
} from '../../skills/runtime-transfer/skill-runtime-capability'
import { callRuntimeEnvironment } from '../../runtime/environments/requests/runtime-environment-transport-routing'
import { registerSkillInstallManagementIpcHandlers } from './skill-install-management-ipc-handlers'
import { wakeHostForSkillInstall } from './skill-install-host-wake'
import { handleMainWindowSkillIpc } from './skill-ipc-main-window'
import { sendBundleInstallProgress, sendSkillInstallProgress } from './skill-install-progress-ipc'
import {
  skillCloudBundlePackageVersionInstallSchema,
  skillCloudBundleShareInstallSchema,
  skillCloudInstallEnvironmentIdSchema,
  skillCloudPackageVersionInstallSchema,
  skillCloudShareInstallSchema
} from './skill-cloud-install-ipc-schemas'
import {
  skillSharePrepareIpcSchema,
  skillSharePublishIpcSchema
} from './skill-share-publishing-ipc-schemas'
import { getRuntimeEnvironmentRegistryRoot } from '../../runtime/environments/catalog/runtime-environment-registry-root'

/** Discovery for Share; `skillDirectories` limits which stopped WSL roots it may read. */
export type SkillShareDiscover = (
  target?: z.infer<typeof SkillDiscoveryTargetSchema>,
  skillDirectories?: readonly string[]
) => Promise<SkillDiscoveryResult>

function registerSharingHandlers(runtime: OrcaRuntimeService, discover: SkillShareDiscover): void {
  const preparations = new SkillSharePreparationService(
    join(app.getPath('userData'), 'skill-share-preparations'),
    {
      findOwnedPackageId: (name, request) => runtime.findOwnedSkillPackageId(name, request),
      publishVersion: (request) => runtime.publishSkillPackageVersion(request),
      createShare: (packageId, request) => runtime.createSkillPackageShare(packageId, request)
    },
    { installStateDirectory: join(app.getPath('userData'), 'skill-installs') }
  )
  handleMainWindowSkillIpc('skills:prepareShare', async (_event, value: unknown) => {
    const input = skillSharePrepareIpcSchema.parse(value)
    const result = await discover(input.target, input.skillDirectories)
    const requested = new Set(input.skillIds)
    const skills = result.skills.filter((candidate) => requested.has(candidate.id))
    if (skills.length !== requested.size) {
      throw new Error('skill-share-source-not-found')
    }
    return preparations.prepare({
      sources: skills.map((skill) => ({ id: skill.name, sourceDirectory: skill.directoryPath })),
      bundleName: input.bundleName,
      description:
        skills.length === 1 ? (skills[0].description ?? '') : `${skills.length} shared skills`,
      packageId: input.packageId
    })
  })
  handleMainWindowSkillIpc('skills:publishShare', async (event, value: unknown) => {
    const input = skillSharePublishIpcSchema.parse(value)
    return preparations.publish(input, (progress) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send('skills:shareProgress', progress)
      }
    })
  })
  handleMainWindowSkillIpc('skills:cancelShare', (_event, id: unknown) => {
    preparations.cancel(z.string().uuid().parse(id))
  })
  handleMainWindowSkillIpc('skills:releaseShare', async (_event, id: unknown) => {
    await preparations.release(z.string().uuid().parse(id))
  })
}

function cancelledSkillInstall(
  operationId: string,
  name: string,
  packageDigest = ''
): { status: 'ok'; value: SkillInstallResult } {
  return {
    status: 'ok',
    value: {
      operationId,
      status: 'cancelled',
      name,
      packageDigest,
      placements: [],
      errorCategory: SKILL_INSTALL_CANCELLED_FAILURE.code,
      failure: SKILL_INSTALL_CANCELLED_FAILURE
    }
  }
}

function cancelledBundleInstall(
  input: { operationId: string; versionId: string; selectedSkillIds: readonly string[] },
  fallbackPackageId: string,
  grant?: SkillCloudDownloadGrant
): { status: 'ok'; value: SkillBundleInstallResult } {
  const manifest = grant && 'skills' in grant.version.manifest ? grant.version.manifest : null
  const selected = new Set(input.selectedSkillIds)
  return {
    status: 'ok',
    value: {
      operationId: input.operationId,
      packageId: grant?.version.packageId ?? fallbackPackageId,
      versionId: grant?.version.versionId ?? input.versionId,
      bundleDigest: manifest?.bundleDigest ?? '',
      status: 'cancelled',
      skills: manifest
        ? manifest.skills
            .filter((skill) => selected.has(skill.id))
            .map((skill) => ({
              skillId: skill.id,
              name: skill.name,
              digest: skill.digest,
              status: 'cancelled' as const,
              placements: [],
              errorCategory: SKILL_INSTALL_CANCELLED_FAILURE.code,
              failure: SKILL_INSTALL_CANCELLED_FAILURE
            }))
        : input.selectedSkillIds.map((skillId) => ({
            skillId,
            name: skillId,
            digest: '',
            status: 'cancelled' as const,
            placements: [],
            errorCategory: SKILL_INSTALL_CANCELLED_FAILURE.code,
            failure: SKILL_INSTALL_CANCELLED_FAILURE
          }))
    }
  }
}

function registerCloudInstallHandlers(runtime: OrcaRuntimeService): void {
  const installCancellation = new SkillRemoteInstallCancellation()
  const authorizeInstall = async <Cancelled, Installed>(
    event: IpcMainInvokeEvent,
    input: {
      operationId: string
      versionId: string
      environmentId?: string
      destination: SkillInstallDestination
    },
    options: {
      checkSupport: (environmentId: string) => Promise<boolean>
      requestGrant: (
        installTarget: 'local' | 'remote',
        signal: AbortSignal
      ) => Promise<SkillCloudOperation<SkillCloudDownloadGrant>>
      cancelled: (grant?: SkillCloudDownloadGrant) => Cancelled
      install: (grant: SkillCloudDownloadGrant, signal: AbortSignal) => Promise<Installed>
    }
  ) => {
    const signal = installCancellation.begin(input.operationId)
    try {
      let grant: SkillCloudOperation<SkillCloudDownloadGrant>
      try {
        sendSkillInstallProgress(event, { operationId: input.operationId, phase: 'authorizing' })
        await wakeHostForSkillInstall(input.environmentId)
        if (signal.aborted) {
          return options.cancelled()
        }
        if (input.environmentId && !(await options.checkSupport(input.environmentId))) {
          return signal.aborted
            ? options.cancelled()
            : { status: 'unsupported' as const, message: SKILL_INSTALL_UPDATE_REQUIRED_MESSAGE }
        }
        if (signal.aborted) {
          return options.cancelled()
        }
        const installTarget = await classifySkillCloudInstallTarget(runtime, input)
        if (signal.aborted) {
          return options.cancelled()
        }
        grant = await options.requestGrant(installTarget, signal)
      } catch (error) {
        if (signal.aborted) {
          return options.cancelled()
        }
        throw error
      }
      if (signal.aborted) {
        return options.cancelled(grant.status === 'ok' ? grant.value : undefined)
      }
      if (grant.status !== 'ok') {
        return grant
      }
      assertSkillCloudGrantVersion(grant.value, input.versionId)
      sendSkillInstallProgress(event, { operationId: input.operationId, phase: 'installing' })
      return await options.install(grant.value, signal)
    } finally {
      installCancellation.finish(input.operationId, signal)
    }
  }
  const runSingleInstall = (
    event: IpcMainInvokeEvent,
    input:
      | (z.infer<typeof skillCloudShareInstallSchema> & { operationId: string })
      | (z.infer<typeof skillCloudPackageVersionInstallSchema> & { operationId: string }),
    fallbackName: string,
    requestGrant: (
      installTarget: 'local' | 'remote',
      signal: AbortSignal
    ) => Promise<SkillCloudOperation<SkillCloudDownloadGrant>>
  ) =>
    authorizeInstall(event, input, {
      checkSupport: (environmentId) =>
        supportsSkillRuntimeInstall(getRuntimeEnvironmentRegistryRoot(), environmentId),
      requestGrant,
      cancelled: (grant) =>
        cancelledSkillInstall(
          input.operationId,
          grant?.version.name ?? fallbackName,
          grant?.version.packageDigest ?? ''
        ),
      install: (grant, signal) => installSkillCloudGrant(runtime, grant, input, signal)
    })
  const runBundleInstall = (
    event: IpcMainInvokeEvent,
    input:
      | (z.infer<typeof skillCloudBundleShareInstallSchema> & { operationId: string })
      | (z.infer<typeof skillCloudBundlePackageVersionInstallSchema> & { operationId: string }),
    fallbackPackageId: string,
    requestGrant: (
      installTarget: 'local' | 'remote',
      signal: AbortSignal
    ) => Promise<SkillCloudOperation<SkillCloudDownloadGrant>>
  ) =>
    authorizeInstall(event, input, {
      checkSupport: async (environmentId) =>
        environmentId.startsWith('ssh:') ||
        supportsSkillRuntimeBundleInstall(getRuntimeEnvironmentRegistryRoot(), environmentId),
      requestGrant,
      cancelled: (grant) => cancelledBundleInstall(input, fallbackPackageId, grant),
      install: (grant, signal) =>
        installSkillBundleCloudGrant(runtime, grant, input, signal, (progress) =>
          sendBundleInstallProgress(event, progress)
        )
    })
  handleMainWindowSkillIpc('skills:resolveShare', (_event, shareId: unknown) =>
    runtime.resolveSkillShare(z.string().min(1).max(128).parse(shareId), {})
  )
  handleMainWindowSkillIpc('skills:installShare', (event, value: unknown) => {
    const parsed = skillCloudShareInstallSchema.parse(value)
    const input = { ...parsed, operationId: parsed.operationId ?? randomUUID() }
    return runSingleInstall(event, input, input.shareId, (installTarget, signal) =>
      runtime.createSkillDownloadGrant(input.shareId, {
        versionId: input.versionId,
        installTarget,
        signal
      })
    )
  })
  handleMainWindowSkillIpc('skills:installBundleShare', (event, value: unknown) => {
    const parsed = skillCloudBundleShareInstallSchema.parse(value)
    const input = { ...parsed, operationId: parsed.operationId ?? randomUUID() }
    return runBundleInstall(event, input, input.shareId, (installTarget, signal) =>
      runtime.createSkillDownloadGrant(input.shareId, {
        versionId: input.versionId,
        installTarget,
        signal
      })
    )
  })
  handleMainWindowSkillIpc('skills:installPackageVersion', (event, value: unknown) => {
    const parsed = skillCloudPackageVersionInstallSchema.parse(value)
    const input = { ...parsed, operationId: parsed.operationId ?? randomUUID() }
    return runSingleInstall(event, input, input.packageId, (installTarget, signal) =>
      runtime.createSkillPackageVersionDownloadGrant(input.packageId, input.versionId, {
        installTarget,
        signal
      })
    )
  })
  handleMainWindowSkillIpc('skills:installBundlePackageVersion', (event, value: unknown) => {
    const parsed = skillCloudBundlePackageVersionInstallSchema.parse(value)
    const input = { ...parsed, operationId: parsed.operationId ?? randomUUID() }
    return runBundleInstall(event, input, input.packageId, (installTarget, signal) =>
      runtime.createSkillPackageVersionDownloadGrant(input.packageId, input.versionId, {
        installTarget,
        signal
      })
    )
  })
  handleMainWindowSkillIpc('skills:cancelInstall', async (_event, value: unknown) => {
    const input = z
      .object({
        operationId: z.string().min(1).max(128),
        environmentId: skillCloudInstallEnvironmentIdSchema.optional()
      })
      .strict()
      .parse(value)
    const operationCancelled = installCancellation.cancel(input.operationId)
    if (!input.environmentId || input.environmentId.startsWith('ssh:')) {
      return {
        cancelled: runtime.cancelSharedSkillInstall(input.operationId) || operationCancelled
      }
    }
    if (
      !(await supportsSkillRuntimeCancellation(
        getRuntimeEnvironmentRegistryRoot(),
        input.environmentId
      ))
    ) {
      return { cancelled: operationCancelled }
    }
    const response = await callRuntimeEnvironment(
      getRuntimeEnvironmentRegistryRoot(),
      input.environmentId,
      'skills.cancelInstall',
      { operationId: input.operationId },
      15_000
    ).catch(() => null)
    const installCancelled =
      response?.ok === true && response.result && typeof response.result === 'object'
        ? (response.result as { cancelled?: unknown }).cancelled === true
        : false
    return { cancelled: operationCancelled || installCancelled }
  })
  handleMainWindowSkillIpc('skills:getPackage', (_event, packageId: unknown) =>
    runtime.getSkillPackage(z.string().min(1).max(128).parse(packageId), {})
  )
  handleMainWindowSkillIpc('skills:listOwnedShares', () => runtime.listOwnedSkillShares({}))
  handleMainWindowSkillIpc('skills:revokeShare', (_event, shareId: unknown) =>
    runtime.revokeSkillShare(z.string().min(1).max(128).parse(shareId), {})
  )
  handleMainWindowSkillIpc('skills:deletePackage', (_event, packageId: unknown) =>
    runtime.deleteSkillPackage(z.string().min(1).max(128).parse(packageId), {})
  )
}

export function registerSkillCloudIpcHandlers(
  runtime: OrcaRuntimeService,
  discover: SkillShareDiscover
): void {
  registerSharingHandlers(runtime, discover)
  registerCloudInstallHandlers(runtime)
  registerSkillInstallManagementIpcHandlers(runtime)
}
