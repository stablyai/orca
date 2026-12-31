import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { IpcMainInvokeEvent } from 'electron'
import { z } from 'zod'
import { isAbortSignalReason } from '#shared/concurrency/abort-signal-reason'
import { SKILL_INSTALL_UPDATE_REQUIRED_MESSAGE } from '#shared/skills/capabilities/skill-install-capability'
import type {
  SkillDiscoveryResult,
  SkillDiscoveryTargetSchema
} from '#shared/skills/discovery/skills'
import type {
  SkillShareInstallOperation,
  SkillBundleShareInstallOperation
} from '#shared/skills/sharing/skill-sharing-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  installSkillBundleCloudGrant,
  installSkillCloudGrant
} from '../../skills/cloud/skill-cloud-grant-installation'
import { SkillRemoteInstallCancellation } from '../../skills/runtime-transfer/skill-remote-install-cancellation'
import { classifySkillCloudInstallTarget } from '../../skills/cloud/skill-cloud-install-target'
import { assertSkillCloudGrantVersion } from '../../skills/cloud/skill-cloud-grant-version'
import { resolveDerivedBundleTarget } from '../../skills/sharing/skill-share-package-target'
import { SkillSharePreparationService } from '../../skills/sharing/skill-share-preparation'
import { isSkillRuntimeTooOld } from '../../skills/runtime-transfer/skill-runtime-capability'
import { registerSkillInstallManagementIpcHandlers } from './skill-install-management-ipc-handlers'
import { wakeHostForSkillInstall } from './skill-install-host-wake'
import { handleMainWindowSkillIpc } from './skill-ipc-main-window'
import { sendBundleInstallProgress, sendSkillInstallProgress } from './skill-install-progress-ipc'
import {
  skillCloudBundlePackageVersionInstallSchema as bundleVersion,
  skillCloudBundleShareInstallSchema as bundleShare,
  skillCloudInstallEnvironmentIdSchema,
  skillCloudPackageVersionInstallSchema as version,
  skillCloudShareInstallSchema as share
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
    join(getAppEnvironment().getPath('userData'), 'skill-share-preparations'),
    {
      findOwnedPackageId: (name, request) => runtime.findOwnedSkillPackageId(name, request),
      publishVersion: (request) => runtime.publishSkillPackageVersion(request),
      createShare: (packageId, request) => runtime.createSkillPackageShare(packageId, request)
    },
    { installStateDirectory: join(getAppEnvironment().getPath('userData'), 'skill-installs') }
  )
  handleMainWindowSkillIpc('skills:prepareShare', async (_event, value: unknown) => {
    const input = skillSharePrepareIpcSchema.parse(value)
    const result = await discover(input.target, input.skillDirectories)
    const requested = new Set(input.skillIds)
    const skills = result.skills.filter((candidate) => requested.has(candidate.id))
    if (skills.length !== requested.size) {
      throw new Error('skill-share-source-not-found')
    }
    // The dialog derives its bundle name; only `orca skills share` lets the user choose one.
    const target = await resolveDerivedBundleTarget(
      {
        findOwnedPackageId: (name, request) => runtime.findOwnedSkillPackageId(name, request),
        getPackage: (packageId, request) => runtime.getSkillPackage(packageId, request)
      },
      {
        bundleName: input.bundleName,
        packageId: input.packageId,
        skillNames: skills.map((skill) => skill.name)
      }
    )
    return preparations.prepare({
      ...target,
      sources: skills.map((skill) => ({ id: skill.name, sourceDirectory: skill.directoryPath })),
      description:
        skills.length === 1 ? (skills[0].description ?? '') : `${skills.length} shared skills`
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

function registerCloudInstallHandlers(runtime: OrcaRuntimeService): void {
  const installs = new SkillRemoteInstallCancellation()
  const onInstall = <T extends { operationId?: string }>(
    channel: string,
    schema: z.ZodType<T>,
    run: (
      event: IpcMainInvokeEvent,
      input: T & { operationId: string },
      signal: AbortSignal
    ) => Promise<SkillShareInstallOperation | SkillBundleShareInstallOperation>
  ) =>
    handleMainWindowSkillIpc(channel, async (event, value: unknown) => {
      const parsed = schema.parse(value)
      const input = { ...parsed, operationId: parsed.operationId ?? randomUUID() }
      const signal = installs.begin(input.operationId)
      try {
        const result = await run(event, input, signal)
        if (result.status !== 'ok') {
          return result
        }
        return { ...result, value: { ...result.value, operationId: input.operationId } }
      } catch (error) {
        if (!isAbortSignalReason(signal, error)) {
          throw error
        }
        return { status: 'cancelled' as const }
      } finally {
        installs.finish(input.operationId, signal)
      }
    })
  handleMainWindowSkillIpc('skills:resolveShare', (_event, shareId: unknown) =>
    runtime.resolveSkillShare(z.string().min(1).max(128).parse(shareId), {})
  )
  onInstall('skills:installShare', share, async (event, input, signal) => {
    sendSkillInstallProgress(event, { operationId: input.operationId, phase: 'authorizing' })
    await wakeHostForSkillInstall(input.environmentId)
    signal.throwIfAborted()
    if (
      input.environmentId &&
      (await isSkillRuntimeTooOld(getRuntimeEnvironmentRegistryRoot(), input.environmentId))
    ) {
      return { status: 'unsupported' as const, message: SKILL_INSTALL_UPDATE_REQUIRED_MESSAGE }
    }
    signal.throwIfAborted()
    const installTarget = await classifySkillCloudInstallTarget(runtime, input)
    signal.throwIfAborted()
    const grant = await runtime.createSkillDownloadGrant(input.shareId, {
      versionId: input.versionId,
      installTarget,
      signal
    })
    if (grant.status === 'ok') {
      signal.throwIfAborted()
      assertSkillCloudGrantVersion(grant.value, input.versionId)
      sendSkillInstallProgress(event, { operationId: input.operationId, phase: 'installing' })
    }
    return grant.status === 'ok'
      ? installSkillCloudGrant(runtime, grant.value, input, signal)
      : grant
  })
  onInstall('skills:installBundleShare', bundleShare, async (event, input, signal) => {
    sendSkillInstallProgress(event, { operationId: input.operationId, phase: 'authorizing' })
    await wakeHostForSkillInstall(input.environmentId)
    signal.throwIfAborted()
    if (
      input.environmentId &&
      !input.environmentId.startsWith('ssh:') &&
      (await isSkillRuntimeTooOld(getRuntimeEnvironmentRegistryRoot(), input.environmentId))
    ) {
      return { status: 'unsupported' as const, message: SKILL_INSTALL_UPDATE_REQUIRED_MESSAGE }
    }
    signal.throwIfAborted()
    const installTarget = await classifySkillCloudInstallTarget(runtime, input)
    signal.throwIfAborted()
    const grant = await runtime.createSkillDownloadGrant(input.shareId, {
      versionId: input.versionId,
      installTarget,
      signal
    })
    if (grant.status === 'ok') {
      signal.throwIfAborted()
      assertSkillCloudGrantVersion(grant.value, input.versionId)
      sendSkillInstallProgress(event, { operationId: input.operationId, phase: 'installing' })
    }
    return grant.status === 'ok'
      ? installSkillBundleCloudGrant(runtime, grant.value, input, signal, (progress) =>
          sendBundleInstallProgress(event, { ...progress, operationId: input.operationId })
        )
      : grant
  })
  onInstall('skills:installPackageVersion', version, async (event, input, signal) => {
    sendSkillInstallProgress(event, { operationId: input.operationId, phase: 'authorizing' })
    await wakeHostForSkillInstall(input.environmentId)
    signal.throwIfAborted()
    if (
      input.environmentId &&
      (await isSkillRuntimeTooOld(getRuntimeEnvironmentRegistryRoot(), input.environmentId))
    ) {
      return { status: 'unsupported' as const, message: SKILL_INSTALL_UPDATE_REQUIRED_MESSAGE }
    }
    signal.throwIfAborted()
    const installTarget = await classifySkillCloudInstallTarget(runtime, input)
    signal.throwIfAborted()
    const grant = await runtime.createSkillPackageVersionDownloadGrant(
      input.packageId,
      input.versionId,
      { installTarget, signal }
    )
    if (grant.status === 'ok') {
      signal.throwIfAborted()
      assertSkillCloudGrantVersion(grant.value, input.versionId)
      sendSkillInstallProgress(event, { operationId: input.operationId, phase: 'installing' })
    }
    return grant.status === 'ok'
      ? installSkillCloudGrant(runtime, grant.value, input, signal)
      : grant
  })
  onInstall('skills:installBundlePackageVersion', bundleVersion, async (event, input, signal) => {
    sendSkillInstallProgress(event, { operationId: input.operationId, phase: 'authorizing' })
    await wakeHostForSkillInstall(input.environmentId)
    signal.throwIfAborted()
    if (
      input.environmentId &&
      !input.environmentId.startsWith('ssh:') &&
      (await isSkillRuntimeTooOld(getRuntimeEnvironmentRegistryRoot(), input.environmentId))
    ) {
      return { status: 'unsupported' as const, message: SKILL_INSTALL_UPDATE_REQUIRED_MESSAGE }
    }
    signal.throwIfAborted()
    const installTarget = await classifySkillCloudInstallTarget(runtime, input)
    signal.throwIfAborted()
    const grant = await runtime.createSkillPackageVersionDownloadGrant(
      input.packageId,
      input.versionId,
      { installTarget, signal }
    )
    if (grant.status === 'ok') {
      signal.throwIfAborted()
      assertSkillCloudGrantVersion(grant.value, input.versionId)
      sendSkillInstallProgress(event, { operationId: input.operationId, phase: 'installing' })
    }
    return grant.status === 'ok'
      ? installSkillBundleCloudGrant(runtime, grant.value, input, signal, (progress) =>
          sendBundleInstallProgress(event, { ...progress, operationId: input.operationId })
        )
      : grant
  })
  handleMainWindowSkillIpc('skills:cancelInstall', (_event, value: unknown) => {
    const input = z
      .object({
        operationId: z.string().min(1).max(128),
        environmentId: skillCloudInstallEnvironmentIdSchema.optional()
      })
      .strict()
      .parse(value)
    return { cancelled: installs.cancel(input.operationId) }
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
