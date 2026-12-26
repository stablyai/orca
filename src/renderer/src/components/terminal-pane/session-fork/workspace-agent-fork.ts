import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import { refreshGitBashBeforeCreate } from '@/lib/workspace/creation/setup/refresh-git-bash-before-create'
import { confirmWorkspaceSetupDecision } from '@/lib/workspace/creation/setup/workspace-setup-trust'
import { prepareDirectWorkItemSetup } from '@/lib/workspace/creation/work-item/direct-work-item-setup'
import { resolveCreatedWorkspaceOtherOwner } from '@/runtime/window-ownership/window-ownership-created-elsewhere-toast'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { reviewSetupTrustMismatch } from '@/store/slices/worktrees/create/created-worktree-setup-trust'
import type { Worktree } from '#shared/worktree/types'
import { pickApprovedSetupHashes } from '#shared/worktree/creation/approved-setup-hashes'
import {
  carryWorkspaceForkChanges,
  readWorkspaceForkStatus,
  workspaceForkHostSupportsCarry,
  type WorkspaceForkCarryFailure,
  type WorkspaceForkCarryRequest
} from './workspace-fork-git'
import { openWorkspaceFork } from './workspace-fork-opening'
import { resolveWorkspaceForkSource, type WorkspaceForkSource } from './workspace-fork-source'
import { workspaceForkSessions } from './workspace-fork-sessions'
import type { PreparedAgentSessionFork } from './terminal-agent-session-fork'

type ResolvedForkSource = NonNullable<ReturnType<typeof resolveWorkspaceForkSource>>

type ForkConversation =
  | { kind: 'session'; key: string; paneKey?: string }
  | { kind: 'transcript'; fork: PreparedAgentSessionFork }
  | { kind: 'none' }

export type WorkspaceAgentForkOptions = {
  name: string
  asChild: boolean
  carry: boolean
  /** Undefined uses the source's current commit, while an empty value uses the project default. */
  base?: string
  conversation: ForkConversation
  launchSource: 'sidebar' | 'terminal_context_menu'
}

export type WorkspaceAgentForkPhase = 'preparing' | 'creating' | 'copying' | 'starting'

/** `stop` leaves the created workspace without running its setup or agent. */
export type WorkspaceForkCarryDecision = 'retry' | 'continue' | 'stop'

export type WorkspaceAgentForkHooks = {
  onPhase: (phase: WorkspaceAgentForkPhase) => void
  onCarryFailure: (failure: WorkspaceForkCarryFailure) => Promise<WorkspaceForkCarryDecision>
}

const OMITTED_PATHS_SHOWN = 5

function notifyOmittedChanges(omitted: readonly string[]): void {
  const shown = omitted.slice(0, OMITTED_PATHS_SHOWN).join(', ')
  toast.warning(
    translate(
      'components.agentSessionFork.carryOmitted',
      'Some changes stayed in the source workspace.'
    ),
    { description: omitted.length > OMITTED_PATHS_SHOWN ? `${shown}, …` : shown }
  )
}

/** Resolves to whether the workspace may open; nothing runs in it while a failed copy is undecided. */
async function carryChangesOrAsk(
  source: ResolvedForkSource,
  child: Worktree,
  hooks: WorkspaceAgentForkHooks
): Promise<boolean> {
  const newRequest = (): WorkspaceForkCarryRequest => ({
    id: createNonSecureContextUuid(),
    unconfirmed: false
  })
  let request = newRequest()
  for (;;) {
    hooks.onPhase('copying')
    const carried = await carryWorkspaceForkChanges(source, child, request)
    if (carried.ok) {
      if (carried.omitted) {
        notifyOmittedChanges(carried.omitted)
      }
      return true
    }
    const decision = await hooks.onCarryFailure(carried)
    if (decision !== 'retry') {
      return decision === 'continue'
    }
    request =
      carried.reason === 'outcome_unknown' ? { ...request, unconfirmed: true } : newRequest()
  }
}

const forksInFlight = new Set<string>()

export async function createWorkspaceAgentFork(
  ref: WorkspaceForkSource,
  options: WorkspaceAgentForkOptions,
  hooks: WorkspaceAgentForkHooks
): Promise<string | null> {
  refreshGitBashBeforeCreate()
  const initial = useAppStore.getState()
  const source = resolveWorkspaceForkSource(initial, ref)
  if (!source) {
    throw new Error(
      translate(
        'components.agentSessionFork.sourceUnavailable',
        'This workspace is no longer available to fork.'
      )
    )
  }
  const key = JSON.stringify([source.hostId, source.worktree.id])
  if (forksInFlight.has(key)) {
    throw new Error(
      translate(
        'components.agentSessionFork.alreadyCreating',
        'A fork is already being created from this workspace.'
      )
    )
  }
  forksInFlight.add(key)
  try {
    return await createForkOnSource(source, options, hooks)
  } finally {
    forksInFlight.delete(key)
  }
}

async function createForkOnSource(
  source: ResolvedForkSource,
  options: WorkspaceAgentForkOptions,
  hooks: WorkspaceAgentForkHooks
): Promise<string | null> {
  hooks.onPhase('preparing')
  const current = await readWorkspaceForkStatus(source)
  const baseBranch = options.base === undefined ? current.head : options.base || undefined
  const conversation = options.conversation
  const native =
    conversation.kind === 'session'
      ? workspaceForkSessions(
          useAppStore.getState(),
          source.worktree.id,
          source.hostId,
          conversation.paneKey
        ).find((session) => session.key === conversation.key)
      : undefined
  if (conversation.kind === 'session' && !native) {
    throw new Error(
      translate(
        'components.agentSessionFork.sessionChanged',
        'The selected conversation changed. Select it again.'
      )
    )
  }

  // The host refuses to create a workspace whose project asks about setup, unless it gets an answer.
  const setupDecision =
    source.repo.hookSettings?.setupRunPolicy === 'ask'
      ? await prepareDirectWorkItemSetup(source.repo, source.hostId)
      : 'inherit'
  if (setupDecision === 'cancelled' || setupDecision === 'review-request') {
    return null
  }
  const setup = await confirmWorkspaceSetupDecision(
    useAppStore.getState,
    source.repo.id,
    setupDecision,
    source.hostId,
    () => false,
    undefined,
    { kind: 'base', baseBranch }
  )
  if (setup === 'cancelled') {
    return null
  }
  const state = useAppStore.getState()
  if (
    !state.repos.some(
      (repo) => repo.id === source.repo.id && getRepoExecutionHostId(repo) === source.hostId
    )
  ) {
    throw new Error(
      translate(
        'components.agentSessionFork.sourceUnavailable',
        'This workspace is no longer available to fork.'
      )
    )
  }
  const parentCandidate = options.asChild
    ? resolveWorkspaceForkSource(state, {
        worktreeId: source.worktree.id,
        hostId: source.hostId
      })
    : null
  const parent =
    parentCandidate?.repo.id === source.repo.id &&
    (await readWorkspaceForkStatus(parentCandidate).then(
      () => true,
      () => false
    ))
  // A paired host opens a new workspace's terminals itself, unless it is asked to wait.
  const holdTerminals = await workspaceForkHostSupportsCarry(source)
  const carry = options.carry && options.base === undefined
  if (carry && !holdTerminals) {
    throw new Error(
      translate(
        'components.agentSessionFork.carryNeedsHost',
        'Copying changes requires a compatible workspace host.'
      )
    )
  }
  hooks.onPhase('creating')
  const created = await useAppStore.getState().createWorktree({
    repoId: source.repo.id,
    name: options.name,
    baseBranch,
    setupDecision: setup.setupDecision,
    telemetrySource: options.launchSource,
    createdWithAgent:
      native?.session.agent ??
      (conversation.kind === 'transcript' ? (conversation.fork.agent ?? undefined) : undefined),
    compareBaseRef:
      options.base === undefined ? current.branch?.replace(/^refs\/heads\//, '') : undefined,
    options: {
      executionHostId: source.hostId,
      ...(parent ? { parentWorktreeId: source.worktree.id } : {}),
      holdTerminals,
      ...pickApprovedSetupHashes(setup)
    }
  })
  const child = created.worktree
  if (carry && !(await carryChangesOrAsk(source, child, hooks))) {
    toast.warning(
      translate(
        'components.agentSessionFork.leftPaused',
        'The workspace was created. Its setup and agent were not started.'
      )
    )
    return child.id
  }
  hooks.onPhase('starting')
  if (holdTerminals) {
    reviewSetupTrustMismatch(
      useAppStore.getState,
      source.repo.id,
      source.hostId,
      created,
      source.target
    )
  }
  await openWorkspaceFork({
    source,
    child,
    terminalsHeld: holdTerminals && source.target.kind === 'environment',
    // Approval saved for the project carries no decision; the host checks it before returning setup.
    ...(created.setup && setup.trustDecision !== 'skip' ? { setup: created.setup } : {}),
    ...(created.defaultTabs
      ? {
          defaultTabs:
            setup.trustDecision === 'skip'
              ? { ...created.defaultTabs, runCommands: false }
              : created.defaultTabs
        }
      : {}),
    session: native?.session ?? null,
    transcript: conversation.kind === 'transcript' ? conversation.fork : null,
    otherOwner: resolveCreatedWorkspaceOtherOwner(created, source.hostId, {
      repoId: source.repo.id,
      hasParentWorktree: Boolean(parent)
    })
  })
  return child.id
}
