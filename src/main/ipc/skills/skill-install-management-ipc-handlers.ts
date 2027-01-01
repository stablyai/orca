import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { SKILL_INSTALL_UPDATE_REQUIRED_MESSAGE } from '#shared/skills/capabilities/skill-install-capability'
import {
  SkillBundleInstallPreviewRequestSchema,
  SkillBundleInstallPreviewSchema
} from '#shared/skills/installation/skill-bundle-install-contract'
import {
  ManagedSkillInstallListSchema,
  SkillInstallDestinationSchema,
  SkillInstallPreviewSchema,
  SkillInstallResultSchema,
  SkillPackageIdentitySchema
} from '#shared/skills/installation/skill-install-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  supportsSkillRuntimeBundleInstall,
  supportsSkillRuntimeManagement
} from '../../skills/runtime-transfer/skill-runtime-capability'
import { withKnownSkillDigests } from '../../skills/host-takeover/known-skill-digests'
import { SkillKeptForWslHostError } from '../../skills/host-takeover/wsl-host-skill-takeover'
import { listWslDistrosAsync } from '../../wsl/discovery/distro-catalog'
import { callRuntimeEnvironment } from '../../runtime/environments/requests/runtime-environment-transport-routing'
import { wakeHostForSkillInstall } from './skill-install-host-wake'
import { handleMainWindowSkillIpc } from './skill-ipc-main-window'
import { getRuntimeEnvironmentRegistryRoot } from '../../runtime/environments/catalog/runtime-environment-registry-root'

// Outlasts the host's 60 s wait for a stopped WSL distro.
const SKILL_PREVIEW_TIMEOUT_MS = 90_000
const environmentIdSchema = lazyZodSchema(() => z.string().min(1).max(128))
const skillNameSchema = lazyZodSchema(() => z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/))
const installPreviewSchema = lazyZodSchema(() =>
  z
    .object({
      environmentId: environmentIdSchema.optional(),
      package: SkillPackageIdentitySchema,
      name: skillNameSchema,
      destination: SkillInstallDestinationSchema
    })
    .strict()
)
const removeSchema = lazyZodSchema(() =>
  z
    .object({
      environmentId: environmentIdSchema.optional(),
      name: skillNameSchema,
      destination: SkillInstallDestinationSchema,
      conflictResolution: z.enum(['replace-and-discard-local', 'cancel']).optional()
    })
    .strict()
)

type BundlePreviewInput = z.infer<typeof SkillBundleInstallPreviewRequestSchema> & {
  environmentId?: string
}

const REMOTE_BUNDLE_PREVIEW_CONCURRENCY = 8

async function previewBundleInstall(runtime: OrcaRuntimeService, input: BundlePreviewInput) {
  if (!input.environmentId) {
    return runtime.previewSharedSkillBundleInstallRequest(input)
  }
  const environmentId = input.environmentId
  const previews: z.infer<typeof SkillInstallPreviewSchema>[] = []
  const known = await withKnownSkillDigests(
    {
      stateDirectory: join(getAppEnvironment().getPath('userData'), 'skill-installs'),
      environmentId,
      scope: input.destination.scope,
      names: input.selectedSkills.map((skill) => skill.name)
    },
    {}
  )
  for (
    let offset = 0;
    offset < input.selectedSkills.length;
    offset += REMOTE_BUNDLE_PREVIEW_CONCURRENCY
  ) {
    const batch = input.selectedSkills.slice(offset, offset + REMOTE_BUNDLE_PREVIEW_CONCURRENCY)
    previews.push(
      ...(await Promise.all(
        batch.map(async (skill) => {
          const request = {
            package: {
              packageId: input.package.packageId,
              versionId: input.package.versionId,
              packageDigest: skill.digest,
              archiveSha256: input.package.archiveSha256,
              compressedBytes: input.package.compressedBytes
            },
            name: skill.name,
            destination: input.destination,
            ...known
          }
          const response = await callRuntimeEnvironment(
            getRuntimeEnvironmentRegistryRoot(),
            environmentId,
            'skills.previewInstall',
            request,
            SKILL_PREVIEW_TIMEOUT_MS
          )
          if (response.ok !== true) {
            throw new Error(`skill-bundle-preview-remote-${response.error.code}`)
          }
          return SkillInstallPreviewSchema.parse(response.result)
        })
      ))
    )
  }
  return SkillBundleInstallPreviewSchema.parse({
    packageId: input.package.packageId,
    versionId: input.package.versionId,
    bundleDigest: input.package.bundleDigest,
    destinationIdentity: previews[0]?.destinationIdentity ?? '',
    skills: input.selectedSkills.map((skill, index) => ({
      ...skill,
      currentState: previews[index].currentState
    }))
  })
}

export function registerSkillInstallManagementIpcHandlers(runtime: OrcaRuntimeService): void {
  handleMainWindowSkillIpc('skills:listWslDistros', async (_event, environmentIdValue: unknown) => {
    const environmentId = environmentIdSchema.optional().parse(environmentIdValue)
    if (!environmentId) {
      return listWslDistrosAsync()
    }
    const response = await callRuntimeEnvironment(
      getRuntimeEnvironmentRegistryRoot(),
      environmentId,
      'host.wsl.listDistros',
      {},
      15_000
    )
    return response.ok === true && Array.isArray(response.result)
      ? response.result.filter((distro): distro is string => typeof distro === 'string')
      : []
  })
  handleMainWindowSkillIpc('skills:previewInstall', async (_event, value: unknown) => {
    const input = installPreviewSchema.parse(value)
    const request = { package: input.package, name: input.name, destination: input.destination }
    if (!input.environmentId) {
      return {
        status: 'ok' as const,
        value: await runtime.previewSharedSkillInstallRequest(request)
      }
    }
    await wakeHostForSkillInstall(input.environmentId)
    const userDataPath = getAppEnvironment().getPath('userData')
    if (!(await supportsSkillRuntimeManagement(userDataPath, input.environmentId))) {
      return { status: 'unsupported' as const, message: SKILL_INSTALL_UPDATE_REQUIRED_MESSAGE }
    }
    const response = await callRuntimeEnvironment(
      userDataPath,
      input.environmentId,
      'skills.previewInstall',
      await withKnownSkillDigests(
        {
          stateDirectory: join(userDataPath, 'skill-installs'),
          environmentId: input.environmentId,
          scope: request.destination.scope,
          names: [request.name]
        },
        request
      ),
      SKILL_PREVIEW_TIMEOUT_MS
    )
    if (response.ok !== true) {
      throw new Error(`skill-preview-remote-${response.error.code}`)
    }
    return { status: 'ok' as const, value: SkillInstallPreviewSchema.parse(response.result) }
  })
  handleMainWindowSkillIpc('skills:previewBundleInstall', async (_event, value: unknown) => {
    const parsed = z
      .object({
        environmentId: environmentIdSchema.optional(),
        package: SkillBundleInstallPreviewRequestSchema.shape.package,
        selectedSkills: SkillBundleInstallPreviewRequestSchema.shape.selectedSkills,
        destination: SkillInstallDestinationSchema
      })
      .strict()
      .parse(value)
    await wakeHostForSkillInstall(parsed.environmentId)
    if (
      parsed.environmentId &&
      (!(await supportsSkillRuntimeManagement(
        getRuntimeEnvironmentRegistryRoot(),
        parsed.environmentId
      )) ||
        !(await supportsSkillRuntimeBundleInstall(
          getRuntimeEnvironmentRegistryRoot(),
          parsed.environmentId
        )))
    ) {
      return { status: 'unsupported' as const, message: SKILL_INSTALL_UPDATE_REQUIRED_MESSAGE }
    }
    return { status: 'ok' as const, value: await previewBundleInstall(runtime, parsed) }
  })
  handleMainWindowSkillIpc('skills:removeInstall', async (_event, value: unknown) => {
    const input = removeSchema.parse(value)
    const request = {
      operationId: randomUUID(),
      name: input.name,
      destination: input.destination,
      conflictResolution: input.conflictResolution
    }
    if (!input.environmentId) {
      try {
        return {
          status: 'ok' as const,
          value: await runtime.removeSharedSkillInstallRequest(request)
        }
      } catch (error) {
        if (error instanceof SkillKeptForWslHostError) {
          const { distro, reason, unreadableRecord } = error
          return { status: 'kept-for-host' as const, distro, reason, unreadableRecord }
        }
        throw error
      }
    }
    const userDataPath = getAppEnvironment().getPath('userData')
    if (!(await supportsSkillRuntimeManagement(userDataPath, input.environmentId))) {
      return { status: 'unsupported' as const, message: SKILL_INSTALL_UPDATE_REQUIRED_MESSAGE }
    }
    const response = await callRuntimeEnvironment(
      userDataPath,
      input.environmentId,
      'skills.removeInstall',
      request,
      5 * 60_000
    )
    if (response.ok !== true) {
      throw new Error(`skill-remove-remote-${response.error.code}`)
    }
    return { status: 'ok' as const, value: SkillInstallResultSchema.parse(response.result) }
  })
  handleMainWindowSkillIpc(
    'skills:listManagedInstalls',
    async (_event, environmentIdValue: unknown) => {
      const environmentId = environmentIdSchema.optional().parse(environmentIdValue)
      if (!environmentId) {
        return { status: 'ok' as const, value: await runtime.listManagedSkillInstalls() }
      }
      if (environmentId.startsWith('ssh:')) {
        const value = await runtime.listManagedSkillInstalls(environmentId.slice('ssh:'.length))
        return { status: 'ok' as const, value }
      }
      const userDataPath = getAppEnvironment().getPath('userData')
      if (!(await supportsSkillRuntimeManagement(userDataPath, environmentId))) {
        return { status: 'unsupported' as const, message: SKILL_INSTALL_UPDATE_REQUIRED_MESSAGE }
      }
      const response = await callRuntimeEnvironment(
        userDataPath,
        environmentId,
        'skills.listManagedInstalls',
        {},
        30_000
      )
      if (response.ok !== true) {
        throw new Error(`skill-list-managed-remote-${response.error.code}`)
      }
      return { status: 'ok' as const, value: ManagedSkillInstallListSchema.parse(response.result) }
    }
  )
}
