import type { Repo } from '../../../../shared/repository/repo-types'
import { isGeneratedWorktreeCreateName } from '#shared/new-workspace/worktree-create-retry-policy'
import { getWorktreeFolderNameParts } from '../worktree-create-candidates'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type {
  CreateWorktreeArgs,
  CreateWorktreeProgressEvent
} from '../../../../shared/worktree/create-types'
import type {
  AutomationWorkspaceProvenance,
  CliWorkspaceProvenance
} from '../../../../shared/worktree/types'
import {
  broadcastToFullWindowsOrFallback,
  type BroadcastableWindow
} from '../../../host/full-window-broadcast-port'
import type { Store } from '../../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import {
  localWorktreeCreateExecutionHost,
  type WorktreeCreateTimingRecorder
} from '../worktree-create-timing'
import {
  getLocalProjectGitExecOptions,
  getLocalProjectWorktreeGitOptions,
  getWorktreeCreationMirrorDistro
} from '../../execution-host/project-runtime-git-options'
import {
  computeWorktreePath,
  ensurePathWithinWorkspace,
  getWorktreeNameGitPlatform,
  getWorktreePathSettings,
  sanitizeWorktreeBranchName,
  sanitizeWorktreeName
} from '../../paths/worktree-logic'

export type CreateWorktreeArgsWithSystemProvenance = CreateWorktreeArgs & {
  automationProvenance?: AutomationWorkspaceProvenance
  cliProvenance?: CliWorkspaceProvenance
}

export type LocalWorktreeCreateRequest = {
  args: CreateWorktreeArgsWithSystemProvenance
  repo: Repo
  store: Store
  mainWindow: BroadcastableWindow | null
  runtime: OrcaRuntimeService
  timing: WorktreeCreateTimingRecorder
}

/** What every stage of one desktop create reads; nothing here changes once the create starts. */
export type LocalWorktreeCreate = Readonly<
  LocalWorktreeCreateRequest & {
    settings: GlobalSettings
    pathSettings: ReturnType<typeof getWorktreePathSettings>
    gitExecOptions: ReturnType<typeof getLocalProjectGitExecOptions>
    gitOptions: ReturnType<typeof getLocalProjectWorktreeGitOptions>
    /** `gitOptions` as trailing arguments, absent when there is nothing to pass. */
    gitOptionArgs: [] | [{ wslDistro?: string }]
    sanitizedName: string
    branchSafeName: string
  }
>

export function openLocalWorktreeCreate(request: LocalWorktreeCreateRequest): LocalWorktreeCreate {
  const { args, repo, store, timing } = request
  const settings = store.getSettings()
  const pathSettings = getWorktreePathSettings(
    repo,
    settings,
    getWorktreeCreationMirrorDistro(store, repo)
  )
  const gitExecOptions = getLocalProjectGitExecOptions(store, repo)
  const gitOptions = getLocalProjectWorktreeGitOptions(store, repo)
  timing.recordExecutionHost(localWorktreeCreateExecutionHost(gitExecOptions))
  const gitPlatform = getWorktreeNameGitPlatform(repo.path, gitOptions)
  return {
    ...request,
    settings,
    pathSettings,
    gitExecOptions,
    gitOptions,
    gitOptionArgs: Object.keys(gitOptions).length > 0 ? [gitOptions] : [],
    sanitizedName: sanitizeWorktreeName(args.name, gitPlatform),
    branchSafeName: sanitizeWorktreeBranchName(args.name, gitPlatform)
  }
}

type LocalCreateNaming = {
  readonly args: Pick<CreateWorktreeArgs, 'nameWasGenerated'>
  readonly sanitizedName: string
}

export function shouldRetireLocalCreateName({ args, sanitizedName }: LocalCreateNaming): boolean {
  return args.nameWasGenerated === true && isGeneratedWorktreeCreateName(sanitizedName)
}

/** A typed name's `-N` retry suffix becomes the folder pattern's {salt}. */
export function localCreatePath(
  create: LocalCreateNaming & {
    readonly repo: Pick<Repo, 'path'>
    readonly pathSettings: LocalWorktreeCreate['pathSettings']
  },
  workspaceRoot: string,
  candidate: string
): string {
  const { name, salt } = getWorktreeFolderNameParts(
    create.sanitizedName,
    candidate,
    shouldRetireLocalCreateName(create)
  )
  return ensurePathWithinWorkspace(
    computeWorktreePath(name, create.repo.path, create.pathSettings, workspaceRoot, salt),
    workspaceRoot
  )
}

// Report fetching/creating separately; checkout carries Git progress and null marks completion.
export function emitLocalCreateProgress(
  { mainWindow, args }: LocalWorktreeCreate,
  phase: CreateWorktreeProgressEvent['phase'],
  detail?: Pick<CreateWorktreeProgressEvent, 'checkout' | 'worktreeId'>
): void {
  const event: CreateWorktreeProgressEvent = { creationId: args.creationId, phase, ...detail }
  broadcastToFullWindowsOrFallback(mainWindow, 'createWorktree:progress', event)
}
