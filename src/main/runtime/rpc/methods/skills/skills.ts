import { defineMethod } from '../../core'
import { resolveDiscoveryTarget } from './skills-discovery-target'
import { SKILLS_SHARE_METHOD } from './skills-share-method'
import type { z } from 'zod'
import { getAppEnvironment } from '../../../../../shared/app-lifecycle/app-environment'
import { SkillDeleteRequestSchema } from '../../../../../shared/skills/deletion/skill-delete-contract'
import {
  BundledSkillAutoUpdateRequestSchema,
  BundledSkillExecuteRequestSchema,
  BundledSkillPlanRequestSchema
} from '../../../../../shared/skills/bundled/bundled-skill-plan'
import {
  previewSkillDeleteRequest,
  runSkillDeleteRequest,
  type SkillDeleteRequestDependencies
} from '../../../../skills/skill-delete/skill-delete-request'
import {
  SkillInstallPreviewRequestSchema,
  SkillInstallRequestSchema,
  SkillRemoveRequestSchema
} from '../../../../../shared/skills/installation/skill-install-contract'
import {
  SkillBundleInstallProgressSchema,
  SkillBundleInstallRequestSchema
} from '../../../../../shared/skills/installation/skill-bundle-install-contract'
import {
  SkillUploadBeginRequestSchema,
  SkillUploadChunkRequestSchema,
  SkillUploadCommitRequestSchema
} from '../../../../../shared/skills/sharing/skill-upload-session-contract'
import {
  discoveredWindowsSkill,
  discoverSkillsOnTarget,
  type ResolvedSkillDiscoveryTarget
} from '../../../../skills/discovery/skill-discovery-target'
import { SKILL_INSTALL_RESULT_V2_CAPABILITY } from '../../../../../shared/skills/capabilities/skill-install-capability'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { WorkspaceLookupsPart } from '../../../workspaces/catalog/workspace-lookups-part'
import type { RuntimeCommands } from '../../../construction/runtime-commands-contract'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  SkillsCancelInstallParams,
  SkillsDiscoverParams,
  SkillsPreviewFileParams,
  SkillsGetInstallProgressParams
} from '../../../../../shared/rpc-contract/skills/skills-params'
import { unavailableWhileWslDistroStopped } from '../../../../skills/discovery/skill-discovery-stopped-wsl-roots'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

// A caller naming only the workspace gets its folder from the host, which refuses SSH workspaces like desktop.
async function withWorkspaceCwd(
  params: z.infer<typeof SkillsDiscoverParams>,
  commands: Pick<RuntimeCommands, 'resolveRuntimeFileTarget'>
): Promise<z.infer<typeof SkillsDiscoverParams>> {
  if (params.cwd?.trim() || !params.worktreeId) {
    return params
  }
  const target = await commands.resolveRuntimeFileTarget(`id:${params.worktreeId}`)
  if (parseExecutionHostId(target.executionHostId)?.kind === 'ssh') {
    throw new Error('Skill discovery is unavailable for SSH hosts.')
  }
  return { ...params, cwd: target.worktree.path }
}

// A bot's chats also load its linked projects' skills, so its home lists them as chat does.
function withBotLinkedSkills(
  target: ResolvedSkillDiscoveryTarget,
  linkedSkillsFolder: string | null
): ResolvedSkillDiscoveryTarget {
  return linkedSkillsFolder && target.kind === 'native-host'
    ? { ...target, linkedSkillsFolder }
    : target
}

function skillDeleteDependencies(
  runtime: Pick<OrcaRuntimeService, 'resolveSkillDiscoveryProviderRoots'> & {
    parts: { catalog: Pick<WorkspaceLookupsPart, 'listRepos'> }
  }
): SkillDeleteRequestDependencies {
  return {
    repos: () => runtime.parts.catalog.listRepos(),
    resolveProviderRootOverrides: (target) => runtime.resolveSkillDiscoveryProviderRoots(target),
    userDataPath: getAppEnvironment().getPath('userData')
  }
}

export const SKILL_METHODS = [
  defineMethod({
    name: 'skills.discover',
    permission: 'workspace',
    share: 'not-shared',
    // The host that owns the workspace scans its skills.
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: SkillsDiscoverParams,
    handler: async (params, { runtime, clientKind }) => {
      const result = await unavailableWhileWslDistroStopped(async () => {
        // Resolve WSL preferences on the executing host; remote clients provide workspace identity, not trusted runtime absence.
        const resolvedTarget = withBotLinkedSkills(
          await resolveDiscoveryTarget(
            await withWorkspaceCwd(params, runtime.parts.commands),
            runtime.parts.catalog,
            { refuseStoppedWslDistro: true }
          ),
          runtime.parts.bots.botLinkedSkillsFolderOfHome(params.worktreeId)
        )
        return discoverSkillsOnTarget(resolvedTarget, runtime.parts.catalog.listRepos(), {
          providerRootOverrides: await runtime.resolveSkillDiscoveryProviderRoots(resolvedTarget),
          refresh: params.refresh === true
        })
      }, params.sourceKinds)
      if (params.compact === true) {
        const [{ resolveReplySnapshot }, { compactSkillDiscoveryReply }] = await Promise.all([
          import('../../workspace-client-views/content-snapshot-id'),
          import('./skills-mobile-projection')
        ])
        return resolveReplySnapshot(
          compactSkillDiscoveryReply(result, params.agent),
          params.afterSnapshotId
        )
      }
      if (clientKind === 'mobile') {
        const { boundSkillDiscoveryDescriptions } = await import('./skills-mobile-projection')
        return boundSkillDiscoveryDescriptions(result)
      }
      return result
    }
  }),
  defineMethod({
    name: 'skills.previewFile',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: SkillsPreviewFileParams,
    handler: async ({ skillId, relativePath }, { runtime }) => {
      const { previewSkillFile } = await import('../../../../skills/discovery/skill-file-preview')
      if (process.platform === 'win32') {
        const skill = discoveredWindowsSkill(skillId, runtime.parts.catalog.listRepos())
        return skill ? previewSkillFile(skill, relativePath) : { content: null }
      }
      const target = await resolveDiscoveryTarget({}, runtime.parts.catalog, {
        refuseStoppedWslDistro: true
      })
      if (target.kind !== 'native-host') {
        throw new Error('Skill preview unavailable')
      }
      const result = await discoverSkillsOnTarget(target, runtime.parts.catalog.listRepos(), {
        providerRootOverrides: await runtime.resolveSkillDiscoveryProviderRoots(target)
      })
      const skill = result.skills.find((entry) => entry.id === skillId && entry.installed)
      if (!skill) {
        throw new Error('Skill not found')
      }
      return previewSkillFile(skill, relativePath)
    }
  }),
  defineMethod({
    name: 'skills.previewDelete',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: SkillDeleteRequestSchema,
    handler: async (params, { runtime }) =>
      previewSkillDeleteRequest(
        params,
        await resolveDiscoveryTarget(params.target ?? {}, runtime.parts.catalog),
        skillDeleteDependencies(runtime)
      )
  }),
  defineMethod({
    name: 'skills.delete',
    permission: 'skills-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: SkillDeleteRequestSchema,
    handler: async (params, { runtime }) =>
      runSkillDeleteRequest(
        params,
        await resolveDiscoveryTarget(params.target ?? {}, runtime.parts.catalog),
        skillDeleteDependencies(runtime)
      )
  }),
  // The host plans Orca's skills on its own disk; a paired client never sends a WSL target.
  defineMethod({
    name: 'skills.planBundledOrca',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BundledSkillPlanRequestSchema,
    handler: (params, { runtime }) => runtime.planLocalBundledSkills(params)
  }),
  defineMethod({
    name: 'skills.executeBundledOrca',
    permission: 'skills-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BundledSkillExecuteRequestSchema,
    handler: (params, { runtime }) => runtime.executeLocalBundledSkills(params)
  }),
  defineMethod({
    name: 'skills.autoUpdateBundledOrca',
    permission: 'skills-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BundledSkillAutoUpdateRequestSchema,
    handler: (params, { runtime }) => runtime.autoUpdateLocalBundledSkills(params)
  }),
  SKILLS_SHARE_METHOD,
  defineMethod({
    name: 'skills.install',
    permission: 'skills-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: SkillInstallRequestSchema,
    handler: async (params, { runtime, signal, clientCapabilities }) => {
      const result = await runtime.installSharedSkillRequest(params, signal)
      if (
        result.status === 'cancelled' &&
        !clientCapabilities?.includes(SKILL_INSTALL_RESULT_V2_CAPABILITY)
      ) {
        return {
          ...result,
          status: 'failed' as const,
          errorCategory: result.failure?.code ?? 'skill-install-cancelled',
          failure: undefined
        }
      }
      return result
    }
  }),
  defineMethod({
    name: 'skills.installBundle',
    permission: 'skills-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: SkillBundleInstallRequestSchema,
    handler: (params, { runtime, signal }) =>
      runtime.installSharedSkillBundleRequest(params, signal)
  }),
  defineMethod({
    name: 'skills.cancelInstall',
    permission: 'skills-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: SkillsCancelInstallParams,
    handler: (params, { runtime }) => ({
      cancelled: runtime.cancelSharedSkillInstall(params.operationId)
    })
  }),
  defineMethod({
    name: 'skills.getInstallProgress',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: SkillsGetInstallProgressParams,
    handler: (params, { runtime }) => {
      const progress = runtime.getSharedSkillInstallProgress(params.operationId)
      return progress ? SkillBundleInstallProgressSchema.parse(progress) : null
    }
  }),
  defineMethod({
    name: 'skills.previewInstall',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: SkillInstallPreviewRequestSchema,
    handler: (params, { runtime }) => runtime.previewSharedSkillInstallRequest(params)
  }),
  defineMethod({
    name: 'skills.removeInstall',
    permission: 'skills-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: SkillRemoveRequestSchema,
    handler: (params, { runtime }) => runtime.removeSharedSkillInstallRequest(params)
  }),
  defineMethod({
    name: 'skills.listManagedInstalls',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: (_params, { runtime }) => runtime.listManagedSkillInstalls()
  }),
  defineMethod({
    name: 'skills.beginUpload',
    permission: 'skills-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: SkillUploadBeginRequestSchema,
    handler: (params, { runtime }) => runtime.beginSkillUpload(params)
  }),
  defineMethod({
    name: 'skills.uploadChunk',
    permission: 'skills-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: SkillUploadChunkRequestSchema,
    handler: (params, { runtime }): Promise<RpcResultByMethod['skills.uploadChunk']> =>
      runtime.appendSkillUploadChunk(params)
  }),
  defineMethod({
    name: 'skills.commitUpload',
    permission: 'skills-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: SkillUploadCommitRequestSchema,
    handler: (params, { runtime }) => runtime.commitSkillUpload(params.uploadId)
  }),
  defineMethod({
    name: 'skills.cancelUpload',
    permission: 'skills-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: SkillUploadCommitRequestSchema,
    handler: (params, { runtime }) => runtime.cancelSkillUpload(params.uploadId)
  })
]
