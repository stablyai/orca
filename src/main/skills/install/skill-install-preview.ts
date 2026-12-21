import { canonicalPath } from './skill-install-paths'

import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  SkillInstallPreview,
  SkillInstallPreviewRequest
} from '../../../shared/skills/installation/skill-install-contract'
import {
  SkillBundleInstallPreviewSchema,
  type SkillBundleInstallPreview,
  type SkillBundleInstallPreviewRequest
} from '../../../shared/skills/installation/skill-bundle-install-contract'
import type { SkillInstallDestinationAuthority } from './skill-install-destinations'
import { resolveSkillInstallDestination } from './skill-install-destinations'
import { inspectSkillCanonicalState } from './skill-canonical-install-state'
import { readSkillInstallReceipt } from '../transaction-state/skill-install-provenance'
import {
  resolveSkillProviderDestinations,
  type SkillProviderRootOverrides
} from '../providers/skill-provider-destinations'
import { nativeSkillInstallFilesystem } from '../filesystem/skill-install-filesystem'

import { detectSkillProvidersInWsl } from '../providers/skill-wsl-provider-detection'
import { createWslSkillInstallFilesystem } from '../filesystem/skill-wsl-install-filesystem'

export type ManagementDependencies = {
  authority: SkillInstallDestinationAuthority
  stateDirectory: string
  detectProviders(): Promise<readonly string[]>
  resolveProviderRootOverrides?: (
    destination: PreviewContext['destination']
  ) => Promise<SkillProviderRootOverrides> | SkillProviderRootOverrides
}

type PreviewContext = {
  destination: Awaited<ReturnType<typeof resolveSkillInstallDestination>>
  filesystem: ReturnType<typeof createWslSkillInstallFilesystem> | undefined
  installStateDirectory: string
  detectedProviders: readonly string[]
  providerRootOverrides?: SkillProviderRootOverrides
}

const BUNDLE_PREVIEW_CONCURRENCY = 8

async function preparePreviewContext(
  destinationRequest: SkillInstallPreviewRequest['destination'],
  dependencies: ManagementDependencies
): Promise<PreviewContext> {
  const destination = await resolveSkillInstallDestination(
    destinationRequest,
    dependencies.authority
  )
  const providerRootOverrides = await dependencies.resolveProviderRootOverrides?.(destination)
  return {
    destination,
    filesystem: destination.wslDistro
      ? createWslSkillInstallFilesystem({
          distro: destination.wslDistro,
          homeDirectory: destination.homeDirectory,
          workspaceDirectory: destination.workspaceDirectory,
          providerRootOverrides
        })
      : undefined,
    installStateDirectory: join(dependencies.stateDirectory, 'skill-installs'),
    detectedProviders: destination.wslDistro
      ? await detectSkillProvidersInWsl(destination.wslDistro)
      : await dependencies.detectProviders(),
    providerRootOverrides
  }
}

async function previewWithContext(
  request: SkillInstallPreviewRequest,
  context: PreviewContext
): Promise<SkillInstallPreview> {
  const path = canonicalPath(context.destination, request.name)
  const receipt = await readSkillInstallReceipt(context.installStateDirectory, path)
  const current = await inspectSkillCanonicalState({
    canonicalPath: path,
    receipt,
    manifest: {
      schemaVersion: 1,
      packageId: request.package.packageId,
      versionId: request.package.versionId,
      name: request.name,
      description: '',
      createdAt: new Date(0).toISOString(),
      files: [],
      packageDigest: request.package.packageDigest
    },
    filesystem: context.filesystem
  })
  const providers = resolveSkillProviderDestinations({
    scope: context.destination.scope,
    homeDirectory: context.destination.homeDirectory,
    workspaceDirectory: context.destination.workspaceDirectory,
    detectedProviders: context.detectedProviders,
    providerRootOverrides: context.providerRootOverrides
  })
  const filesystem = context.filesystem ?? nativeSkillInstallFilesystem
  const aliasPaths = providers
    .filter((provider) => !provider.readsCanonicalRoot)
    .map((provider) => join(provider.rootPath, request.name))
  const aliasInspections =
    aliasPaths.length > 0 && filesystem.inspectPaths
      ? await filesystem.inspectPaths(aliasPaths)
      : null
  return {
    name: request.name,
    packageDigest: request.package.packageDigest,
    destinationIdentity: context.destination.destinationIdentity,
    currentState: current.kind,
    providers: await Promise.all(
      providers.map(async (provider) => {
        const placementPath = join(provider.rootPath, request.name)
        const exists = provider.readsCanonicalRoot
          ? false
          : aliasInspections
            ? (aliasInspections.get(placementPath)?.kind ?? 'missing') !== 'missing'
            : Boolean(await lstat(placementPath).catch(() => null))
        return {
          provider: provider.provider,
          topology: provider.readsCanonicalRoot
            ? ('canonical-copy' as const)
            : ('provider-alias' as const),
          state: provider.readsCanonicalRoot || !exists ? ('ready' as const) : ('conflict' as const)
        }
      })
    )
  }
}

export async function previewSharedSkillInstall(
  request: SkillInstallPreviewRequest,
  dependencies: ManagementDependencies
): Promise<SkillInstallPreview> {
  return previewWithContext(request, await preparePreviewContext(request.destination, dependencies))
}

export async function previewSharedSkillBundleInstall(
  request: SkillBundleInstallPreviewRequest,
  dependencies: ManagementDependencies
): Promise<SkillBundleInstallPreview> {
  const context = await preparePreviewContext(request.destination, dependencies)
  const previews: SkillInstallPreview[] = []
  for (
    let offset = 0;
    offset < request.selectedSkills.length;
    offset += BUNDLE_PREVIEW_CONCURRENCY
  ) {
    const batch = request.selectedSkills.slice(offset, offset + BUNDLE_PREVIEW_CONCURRENCY)
    previews.push(
      ...(await Promise.all(
        batch.map((skill) =>
          previewWithContext(
            {
              package: {
                packageId: request.package.packageId,
                versionId: request.package.versionId,
                packageDigest: skill.digest,
                archiveSha256: request.package.archiveSha256,
                compressedBytes: request.package.compressedBytes
              },
              name: skill.name,
              destination: request.destination
            },
            context
          )
        )
      ))
    )
  }
  return SkillBundleInstallPreviewSchema.parse({
    packageId: request.package.packageId,
    versionId: request.package.versionId,
    bundleDigest: request.package.bundleDigest,
    destinationIdentity: context.destination.destinationIdentity,
    skills: request.selectedSkills.map((skill, index) => ({
      ...skill,
      currentState: previews[index].currentState
    }))
  })
}
