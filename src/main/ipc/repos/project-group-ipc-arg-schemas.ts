import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { normalizeSecretPathScope } from '../../../shared/project/secrets/secret-scope-matching'
import { WorkspaceHookSettingsSchema } from '../../../shared/workspace-setup/hooks/workspace-hook-settings-schema'
import { normalizeExecutionHostId } from '../../../shared/execution-host/execution-host'

export const ProjectGroupCreateArgs = lazyZodSchema(() =>
  z.object({
    name: z.string().min(1),
    parentPath: z.string().nullable().optional(),
    connectionId: z.string().nullable().optional(),
    parentGroupId: z.string().nullable().optional(),
    createdFrom: z.enum(['manual', 'folder-scan', 'migration']).optional()
  })
)

export const ProjectGroupUpdateArgs = lazyZodSchema(() =>
  z.object({
    groupId: z.string().min(1),
    updates: z.object({
      hookSettings: WorkspaceHookSettingsSchema.optional(),
      name: z.string().optional(),
      isCollapsed: z.boolean().optional(),
      tabOrder: z.number().finite().optional(),
      rootProjectOrder: z.number().finite().nullable().optional(),
      color: z.string().nullable().optional()
    })
  })
)

export const ProjectGroupSelectorArgs = lazyZodSchema(() =>
  z.object({
    groupId: z.string().min(1)
  })
)

export const ProjectGroupUpdateManyArgs = lazyZodSchema(() =>
  z.object({
    mutations: z.array(ProjectGroupUpdateArgs)
  })
)

export const ProjectHostSetupExistingFolderIpcArgs = lazyZodSchema(() =>
  z.object({
    projectId: z.string().min(1),
    projectProviderIdentity: z
      .object({
        provider: z.literal('github'),
        owner: z.string().min(1),
        repo: z.string().min(1),
        host: z.string().min(1).optional()
      })
      .optional(),
    hostId: z.string().min(1),
    path: z.string().min(1),
    kind: z.enum(['git', 'folder']).optional(),
    displayName: z.string().min(1).optional(),
    setupMethod: z.enum(['imported-existing-folder', 'cloned']).optional()
  })
)

const LocalWindowsRuntimePreferenceIpcArgs = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('inherit-global') }),
    z.object({ kind: z.literal('windows-host') }),
    z.object({
      kind: z.literal('wsl'),
      distro: z.string().min(1),
      git: z.literal('windows-host').optional()
    })
  ])
)

const ProjectMemberIpcArgs = lazyZodSchema(() =>
  z.object({
    id: z.string().min(1),
    displayName: z.string().min(1),
    kind: z.enum(['git', 'folder']),
    repoId: z.string().min(1).optional(),
    sourcePath: z.string().min(1).optional(),
    sourceHostId: IpcExecutionHostId.optional(),
    gitRemoteIdentity: z
      .object({
        canonicalKey: z.string().min(1),
        remoteName: z.string().min(1),
        remoteUrl: z.string().min(1)
      })
      .optional(),
    defaultRemote: z.string().trim().min(1).max(256).optional(),
    defaultBaseBranch: z.string().trim().min(1).max(256).optional(),
    relativePath: z.string().min(1).optional(),
    description: z.string().optional()
  })
)

const ProjectSecretDeclarationIpcArgs = lazyZodSchema(() =>
  z.object({
    name: z.string().min(1),
    description: z.string().optional(),
    required: z.boolean().optional(),
    stage: z.enum(['build', 'runtime', 'both']).optional(),
    agentExposure: z.enum(['direct', 'sealed']).optional(),
    pathScope: z
      .string()
      .min(1)
      .max(256)
      .refine((v) => normalizeSecretPathScope(v) !== undefined, 'Invalid folder scope path')
      .transform((v) => normalizeSecretPathScope(v))
      .optional()
  })
)

const ProjectSecretConnectorsIpcArgs = lazyZodSchema(() =>
  z.object({
    awsSecretsManager: z
      .object({
        enabled: z.boolean(),
        roleArn: z.string().optional(),
        region: z.string().min(1),
        localProfile: z.string().optional()
      })
      .optional(),
    onepassword: z
      .object({
        enabled: z.boolean(),
        vault: z.string().optional(),
        connectHost: z.string().optional(),
        account: z.string().optional()
      })
      .optional()
  })
)

const ProjectConfigIpcArgs = lazyZodSchema(() =>
  z.object({
    instructionsPath: z.string().optional(),
    disabledSkills: z.record(z.string(), z.boolean()).optional(),
    envVars: z.record(z.string(), z.string()).optional(),
    scopedEnvVars: z.record(z.string(), z.record(z.string(), z.string())).optional(),
    secretDeclarations: z.array(ProjectSecretDeclarationIpcArgs).max(1000).optional(),
    secretConnectors: ProjectSecretConnectorsIpcArgs.optional(),
    agentDefaults: z
      .object({
        agent: z.string().optional(),
        model: z.string().optional(),
        effort: z.string().optional(),
        permissionMode: z.string().optional()
      })
      .optional(),
    mcpServers: z
      .record(
        z.string(),
        z.union([
          z.boolean(),
          z.object({
            enabled: z.boolean().optional(),
            url: z.string().optional(),
            command: z.string().optional(),
            args: z.array(z.string()).optional(),
            envVarNames: z.array(z.string()).optional()
          })
        ])
      )
      .optional()
  })
)

export const ProjectUpdateIpcArgs = lazyZodSchema(() =>
  z.object({
    projectId: z.string().min(1),
    updates: z.object({
      displayName: z.string().min(1).optional(),
      badgeColor: z.string().min(1).optional(),
      shortCode: z.string().optional(),
      members: z.array(ProjectMemberIpcArgs).max(128).optional(),
      config: ProjectConfigIpcArgs.optional(),
      localWindowsRuntimePreference: LocalWindowsRuntimePreferenceIpcArgs.optional()
    })
  })
)

const IpcExecutionHostId = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .transform((value, ctx) => {
      const hostId = normalizeExecutionHostId(value)
      if (!hostId) {
        ctx.addIssue({ code: 'custom', message: 'Invalid host ID' })
        return z.NEVER
      }
      return hostId
    })
)

// Omitted host retains legacy behavior: move the first matching project ID.
export const ProjectGroupMoveProjectArgs = lazyZodSchema(() =>
  z.object({
    projectId: z.string().min(1),
    groupId: z.string().nullable(),
    order: z.number().finite().optional(),
    hostId: IpcExecutionHostId.optional()
  })
)

export const ProjectHostSetupCreateIpcArgs = lazyZodSchema(() =>
  z.object({
    projectId: z.string().min(1),
    hostId: IpcExecutionHostId,
    setupId: z.string().min(1).optional(),
    path: z.string().optional(),
    kind: z.enum(['git', 'folder']).optional(),
    displayName: z.string().min(1).optional(),
    worktreeBasePath: z.string().optional(),
    gitUsername: z.string().optional(),
    setupState: z.enum(['ready', 'not-set-up', 'setting-up', 'error', 'unsupported']).optional(),
    setupMethod: z.enum(['imported-existing-folder', 'cloned', 'provisioned']).optional()
  })
)

export const ProjectHostSetupUpdateIpcArgs = lazyZodSchema(() =>
  z.object({
    setupId: z.string().min(1),
    hostId: IpcExecutionHostId.optional(),
    updates: z.object({
      displayName: z.string().optional(),
      path: z.string().optional(),
      worktreeBasePath: z.string().optional(),
      setupState: z.enum(['ready', 'not-set-up', 'setting-up', 'error', 'unsupported']).optional(),
      setupMethod: z
        .enum(['legacy-repo', 'imported-existing-folder', 'cloned', 'provisioned'])
        .optional(),
      gitUsername: z.string().optional(),
      kind: z.enum(['git', 'folder']).optional()
    })
  })
)

export const ProjectHostSetupDeleteIpcArgs = lazyZodSchema(() =>
  z.object({
    setupId: z.string().min(1),
    hostId: IpcExecutionHostId.optional()
  })
)
