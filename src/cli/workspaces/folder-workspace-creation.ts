import type { AgentLaunchResult } from '../../shared/agent-launch/contracts/agent-launch-intent'
import { AGENT_LAUNCH_CREATE_FOLDER_WORKSPACE_RUNTIME_CAPABILITY } from '../../shared/agent-launch/contracts/agent-launch-runtime-capability'
import type { FolderWorkspaceCreateResult } from '../../shared/folder-workspaces/folder-workspace-create'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import { PROJECT_GROUP_FOLDER_SETUP_RUNTIME_CAPABILITY } from '../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeWorktreeRecord } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import {
  folderIdOfSelector,
  folderWorkspaceKey
} from '../../shared/workspace/identity/workspace-scope'
import {
  callAgentLaunch,
  formatAgentLaunch,
  getAgentLaunchCapabilities,
  getOptionalStartupAgent,
  readCliAgentLaunch
} from '../agents/agent-launch-request'
import { getRequiredStringFlag } from '../arguments/flags'
import type { HandlerContext } from '../dispatch/dispatch'
import { resolveHostFlagTarget } from '../hosts/execution-host-flag'
import { printResult } from '../output/command-result-output'
import { resolveProjectGroupSelector } from './folder-workspace-project-group'
import {
  assertReferenceWritesSupported,
  getCreateReferenceInputs,
  resolveReferenceInputs
} from '../references/reference-input'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { formatWorktreeShow } from './workspace-format'
import { printHookWarning } from './worktree-removal-warnings'
import {
  getOptionalSetupDecision,
  withSetupDecisionRecovery
} from './worktree-setup-decision-recovery'

type Flags = Map<string, string | boolean>

const LEGACY_LINK_FLAGS = ['issue', 'pr', 'linear-issue', 'gitlab-issue', 'gitlab-mr'] as const

const INCOMPATIBLE_FOLDER_CREATE_FLAGS: readonly [string, string][] = [
  [
    'repo',
    'cannot be combined with --project-group. Pass either --project-group for a folder workspace or --repo for a Git worktree.'
  ],
  [
    'project',
    'cannot be combined with --project-group. Pass either --project-group for a folder workspace or --project for a Git worktree.'
  ],
  [
    'project-host-setup',
    'cannot be combined with --project-group. Pass either --project-group for a folder workspace or --project-host-setup for a Git worktree.'
  ],
  ['base-branch', 'does not apply: a folder workspace is not a Git worktree.'],
  ['branch', 'does not apply: a folder workspace has no Git branch.'],
  [
    'parent-worktree',
    'does not apply: a folder workspace cannot have a parent. To nest a worktree under it, pass its folder:<id> to --parent-worktree when creating a worktree.'
  ],
  ['parent-environment', 'does not apply: a folder workspace cannot have a parent.'],
  ['no-parent', 'does not apply: a folder workspace never has a parent.'],
  [
    'comment',
    'does not apply when creating a folder workspace. Set it afterward with orca worktree set --worktree folder:<id> --comment <text>.'
  ],
  ['retry-request', 'is not supported with --project-group yet.'],
  ...LEGACY_LINK_FLAGS.map((flag): [string, string] => [
    flag,
    'does not apply to a folder workspace. Pass --reference <url-or-jira-key> instead.'
  ])
]

function refuseIncompatibleFolderCreateFlags(flags: Flags): void {
  const refused = INCOMPATIBLE_FOLDER_CREATE_FLAGS.find(([flag]) => flags.has(flag))
  if (refused) {
    throw new RuntimeClientError('invalid_argument', `--${refused[0]} ${refused[1]}`)
  }
}

async function assertFolderSetupSupported(client: RuntimeClient): Promise<void> {
  const status = await client.call<RuntimeStatus>('status.get')
  if (!status.result.capabilities?.includes(PROJECT_GROUP_FOLDER_SETUP_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'Update Orca on the computer that owns this project group to control folder workspace setup scripts. Nothing was changed.'
    )
  }
}

async function callFolderWorkspaceCreate(client: RuntimeClient, payload: Record<string, unknown>) {
  try {
    return await client.call<FolderWorkspaceCreateResult>('folderWorkspace.create', payload)
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Orca server does not support creating folder workspaces from the CLI yet. Update Orca on the server and try again.'
      )
    }
    throw error
  }
}

/** Reporting only: never fail after the folder workspace was already created. */
async function showCreatedFolderWorkspace(
  client: RuntimeClient,
  worktreeKey: string
): Promise<RuntimeWorktreeRecord | undefined> {
  try {
    const shown = await client.call<{ worktree: RuntimeWorktreeRecord }>('worktree.show', {
      worktree: worktreeKey,
      matchFolderWorkspaces: true
    })
    return shown.result.worktree
  } catch {
    return undefined
  }
}

async function findCreatedFolderWorkspace(
  client: RuntimeClient,
  worktreeKey: string
): Promise<FolderWorkspace | undefined> {
  const folderId = folderIdOfSelector(worktreeKey)
  if (!folderId) {
    return undefined
  }
  try {
    const listed = await client.call<{ folderWorkspaces: FolderWorkspace[] }>(
      'folderWorkspace.list'
    )
    return listed.result.folderWorkspaces.find((workspace) => workspace.id === folderId)
  } catch {
    return undefined
  }
}

function formatFolderWorkspaceFallback(folderWorkspace: FolderWorkspace): string {
  return [
    `id: ${folderWorkspaceKey(folderWorkspace.id)}`,
    `projectGroupId: ${folderWorkspace.projectGroupId}`,
    `displayName: ${folderWorkspace.name}`,
    `path: ${folderWorkspace.folderPath}`
  ].join('\n')
}

/** Handles `worktree create --project-group`; returns false when creating a Git worktree. */
export async function createFolderWorkspaceIfProjectGroup(
  context: HandlerContext
): Promise<boolean> {
  const { flags, client, json, rawArgs } = context
  if (!flags.has('project-group')) {
    return false
  }
  const projectGroupSelector = getRequiredStringFlag(flags, 'project-group')
  refuseIncompatibleFolderCreateFlags(flags)
  const name = getRequiredStringFlag(flags, 'name')
  if (name.trim() === '') {
    throw new RuntimeClientError('invalid_argument', '--name cannot be blank.')
  }
  const referenceInputs = getCreateReferenceInputs(flags)
  const startupAgent = getOptionalStartupAgent(flags)
  const agentLaunch = startupAgent
    ? readCliAgentLaunch(flags, startupAgent, { createsWorktree: true })
    : undefined
  const activate = flags.get('activate') === true
  if (activate && !agentLaunch) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--activate does not apply when creating a folder workspace without --agent: activating a folder workspace from the CLI is not supported yet.'
    )
  }
  const setupDecision = getOptionalSetupDecision(flags)
  const runHooks = flags.get('run-hooks') === true
  const host = await resolveHostFlagTarget(flags, client)
  const group = await resolveProjectGroupSelector(client, projectGroupSelector, host)
  if (!group.parentPath?.trim()) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Project group "${group.name}" (${group.id}) has no folder path, so it cannot host a folder workspace.`,
      {
        nextSteps: [
          'Choose a folder-backed project group in the Orca sidebar, or import its folder first.'
        ]
      }
    )
  }
  const linkedItems = referenceInputs
    ? await resolveReferenceInputs(context, referenceInputs)
    : undefined
  if (linkedItems) {
    await assertReferenceWritesSupported(client)
  }
  if (setupDecision !== undefined || runHooks) {
    await assertFolderSetupSupported(client)
  }

  const create: Record<string, unknown> = {
    projectGroupId: group.id,
    name,
    ...(group.connectionId ? { connectionId: group.connectionId } : {}),
    ...(linkedItems ? { linkedItems } : {}),
    ...(runHooks ? { runHooks: true } : {}),
    ...(setupDecision ? { setupDecision } : {})
  }

  if (agentLaunch) {
    const capabilities = await getAgentLaunchCapabilities(client)
    if (!capabilities?.includes(AGENT_LAUNCH_CREATE_FOLDER_WORKSPACE_RUNTIME_CAPABILITY)) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Orca host cannot start an agent while creating a folder workspace yet. Update Orca on the execution host, or omit --agent.'
      )
    }
    const launched = await withSetupDecisionRecovery(
      callAgentLaunch(
        client,
        agentLaunch,
        {
          target: { kind: 'create-folder-workspace', create },
          presentation: activate ? 'focused' : 'background'
        },
        capabilities,
        rawArgs
      ),
      agentLaunch.operationId !== undefined
    )
    const [worktree, folderWorkspace] = await Promise.all([
      showCreatedFolderWorkspace(client, launched.result.worktreeId),
      findCreatedFolderWorkspace(client, launched.result.worktreeId)
    ])
    const result: {
      worktree?: RuntimeWorktreeRecord
      folderWorkspace?: FolderWorkspace
      lineage: RuntimeWorktreeRecord['lineage']
      workspaceLineage?: RuntimeWorktreeRecord['workspaceLineage']
      crossStoreLineage?: RuntimeWorktreeRecord['crossStoreLineage']
      launch: AgentLaunchResult & { operationId?: string }
    } = {
      ...(worktree ? { worktree } : {}),
      ...(folderWorkspace ? { folderWorkspace } : {}),
      ...(worktree
        ? {
            lineage: worktree.lineage,
            workspaceLineage: worktree.workspaceLineage ?? null,
            crossStoreLineage: worktree.crossStoreLineage ?? null
          }
        : { lineage: null }),
      launch: launched.result
    }
    printResult({ ...launched, result }, json, (value) =>
      [
        ...(value.worktree
          ? [formatWorktreeShow({ worktree: value.worktree })]
          : value.folderWorkspace
            ? [formatFolderWorkspaceFallback(value.folderWorkspace)]
            : []),
        formatAgentLaunch(value.launch)
      ].join('\n')
    )
    return true
  }

  const created = await withSetupDecisionRecovery(callFolderWorkspaceCreate(client, create))
  const worktree = await showCreatedFolderWorkspace(
    client,
    folderWorkspaceKey(created.result.folderWorkspace.id)
  )
  const payload = {
    ...(worktree ? { worktree } : {}),
    folderWorkspace: created.result.folderWorkspace,
    lineage: null,
    warnings: [],
    ...(created.result.warning ? { warning: created.result.warning } : {}),
    ...(created.result.startupTerminal ? { startupTerminal: created.result.startupTerminal } : {})
  }
  printHookWarning(payload, json)
  printResult({ ...created, result: payload }, json, (value) =>
    value.worktree
      ? formatWorktreeShow({ worktree: value.worktree })
      : formatFolderWorkspaceFallback(value.folderWorkspace)
  )
  return true
}
