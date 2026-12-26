import { readdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { z } from 'zod'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import {
  WorkspaceArchiveRestoreParams,
  WorkspaceMovePrecheckParams
} from '../../../../../../../shared/rpc-contract/orchestration/orchestration-workspace-move-params'
import { getAppEnvironment } from '../../../../../../../shared/app-lifecycle/app-environment'
import type { ProjectGroup } from '../../../../../../../shared/project/groups/project-group-types'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { restoreWorkspaceArchive } from '../../../../../orchestration/workers/session-archive/session-archive-restore'
import { restoreFolderArchive } from '../../../../../orchestration/workers/session-archive/workspace-folder-archive'
import { defineOrchestrationMethod } from '../../access/orchestration-method-access'
import {
  peerOwnerOf,
  requirePeerMayMoveChat,
  requirePeerMayRestore
} from '../../chat/move/chat-move-peer-access'

type PrecheckParams = z.infer<typeof WorkspaceMovePrecheckParams>
type RestoreParams = z.infer<typeof WorkspaceArchiveRestoreParams>

/** Whether this host can take the workspace; `reason` says why not, for the person. */
export type WorkspacePrecheckReceipt =
  | { ok: true; repo: 'present' | 'clonable' | null }
  | { ok: false; reason: string }

export type WorkspaceRestoreReceipt = {
  worktreeId: string
  /** The rebuilt worktree's folder name: the moving chats open in it. */
  worktreeName: string
  /** The project here, by id, for the chats that follow. */
  repo: string | null
  path: string
  branch: string | null
  openedTerminals: number
}

const MAX_FOLDER_NAME_SUFFIX = 50

export const ORCHESTRATION_WORKSPACE_TARGET_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.workspaceMovePrecheck',
    access: { kind: 'reads', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkspaceMovePrecheckParams,
    handler: (params, ctx) => {
      requirePeerMayMoveChat(peerOwnerOf(ctx))
      return precheckWorkspaceHere(ctx.runtime, params)
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.workspaceArchiveRestore',
    access: { kind: 'writes', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkspaceArchiveRestoreParams,
    handler: async (params, ctx) => {
      await requirePeerMayRestore(peerOwnerOf(ctx), params)
      return restoreWorkspaceHere(ctx.runtime, params)
    }
  })
]

/** The target's own check before anything moves: the project is here or clonable, or the folder's group is. */
export async function precheckWorkspaceHere(
  runtime: OrcaRuntimeService,
  params: PrecheckParams
): Promise<WorkspacePrecheckReceipt> {
  if (params.kind === 'folder') {
    const group = localGroupNamed(runtime, params.group)
    return group
      ? { ok: true, repo: null }
      : {
          ok: false,
          reason: `it has no project group named ${params.group ?? '(none)'} on this computer to put the folder in`
        }
  }
  if (params.repo && (await runtime.showRepo(params.repo).catch(() => null))) {
    return { ok: true, repo: 'present' }
  }
  if (!params.cloneUrl) {
    return {
      ok: false,
      reason: `the project ${projectName(params.repo)} is not there, and it has no remote to clone it from`
    }
  }
  if (!(await runtime.isGitAvailable())) {
    return { ok: false, reason: 'git is not installed there, so the project cannot be cloned' }
  }
  return { ok: true, repo: 'clonable' }
}

/**
 * The target half of a workspace move. A worktree: the project here (cloned from the source's
 * remote when missing), a new worktree on the archived branch with the uncommitted work laid back.
 * A folder: its files laid into a new folder of the same-named project group. Then as many fresh
 * terminals as the workspace had open.
 */
export async function restoreWorkspaceHere(
  runtime: OrcaRuntimeService,
  params: RestoreParams
): Promise<WorkspaceRestoreReceipt> {
  const userDataPath = getAppEnvironment().getPath('userData')
  const ref = {
    taskId: params.taskId,
    dispatchId: params.dispatchId,
    generation: params.generation
  }
  if (params.kind === 'folder') {
    const group = localGroupNamed(runtime, params.group)
    if (!group?.parentPath) {
      throw new OrchestrationError(
        'invalid_argument',
        `No project group named ${params.group ?? '(none)'} is on this computer. No effects were applied.`,
        { effectsApplied: false }
      )
    }
    const destination = await freeFolder(group.parentPath, params.name)
    await restoreFolderArchive({ userDataPath, ...ref, destination })
    const created = await runtime.createFolderWorkspace({
      projectGroupId: group.id,
      name: basename(destination),
      folderPath: destination,
      setupDecision: 'skip'
    })
    const worktreeId = `folder:${created.folderWorkspace.id}`
    return {
      worktreeId,
      worktreeName: basename(destination),
      repo: null,
      path: destination,
      branch: null,
      openedTerminals: await openTerminals(runtime, worktreeId, params.terminals)
    }
  }
  const repo = await projectHere(runtime, params)
  const restored = await restoreWorkspaceArchive({
    runtime,
    userDataPath,
    repoSelector: `id:${repo.id}`,
    ...ref,
    worktreeName: params.name
  })
  return {
    worktreeId: restored.worktreeId,
    worktreeName: basename(restored.cwd),
    repo: `id:${repo.id}`,
    path: restored.cwd,
    branch: restored.branch,
    openedTerminals: await openTerminals(runtime, restored.worktreeId, params.terminals)
  }
}

async function projectHere(runtime: OrcaRuntimeService, params: RestoreParams) {
  const present = params.repo ? await runtime.showRepo(params.repo).catch(() => null) : null
  if (present) {
    return present
  }
  if (!params.cloneUrl) {
    throw new OrchestrationError(
      'invalid_argument',
      `The project ${projectName(params.repo)} is not on this computer and has no remote to clone. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  return runtime.cloneRepo(params.cloneUrl, runtime.getDefaultCreateProjectParent())
}

function localGroupNamed(
  runtime: OrcaRuntimeService,
  name: string | undefined
): ProjectGroup | null {
  return (
    runtime
      .listProjectGroups()
      .find((group) => group.name === name && !group.connectionId && group.parentPath) ?? null
  )
}

/** The folder's own name under the group, or the first `<name>-<n>` nothing holds files in. */
async function freeFolder(parent: string, name: string): Promise<string> {
  for (let attempt = 0; attempt <= MAX_FOLDER_NAME_SUFFIX; attempt += 1) {
    const candidate = join(parent, attempt === 0 ? name : `${name}-${attempt + 1}`)
    const held = await readdir(candidate).catch(() => null)
    if (!held || held.length === 0) {
      return candidate
    }
  }
  throw new OrchestrationError(
    'invalid_argument',
    `No free folder name near ${name} in ${parent}. No effects were applied.`,
    { effectsApplied: false }
  )
}

async function openTerminals(
  runtime: OrcaRuntimeService,
  worktreeId: string,
  count: number
): Promise<number> {
  let opened = 0
  for (let index = 0; index < count; index += 1) {
    try {
      await runtime.createTerminal(`id:${worktreeId}`, { focus: false, presentation: 'background' })
      opened += 1
    } catch (error) {
      console.warn('[workspace-move] a terminal did not open in the moved workspace', error)
    }
  }
  return opened
}

function projectName(selector: string | undefined): string {
  return selector?.replace(/^name:/, '') ?? '(unnamed)'
}
