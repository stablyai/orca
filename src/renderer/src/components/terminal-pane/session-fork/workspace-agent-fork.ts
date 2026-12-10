import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { confirmWorkspaceSetupDecision } from '@/lib/workspace/creation/setup/workspace-setup-trust'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { pickApprovedSetupHashes } from '../../../../../shared/worktree/creation/approved-setup-hashes'
import {
  buildAiVaultCliForkStartupForWorktree,
  captureAiVaultCliForkOwner,
  readAiVaultCliForkLaunchSettings
} from '@/lib/agent-session/resume/history/ai-vault-session-fork-startup'
import { launchAiVaultSessionInNewTab } from '@/lib/agent-session/resume/history/launch-ai-vault-session'
import { carryWorkspaceForkChanges, readWorkspaceForkStatus } from './workspace-fork-git'
import { resolveWorkspaceForkSource, type WorkspaceForkSource } from './workspace-fork-source'
import { workspaceForkSessions } from './workspace-fork-sessions'
import {
  launchTerminalTranscriptFork,
  type PreparedAgentSessionFork
} from './terminal-agent-session-fork'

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

type CarryFailure = Extract<Awaited<ReturnType<typeof carryWorkspaceForkChanges>>, { ok: false }>

function notifyCarryFailure(failure: CarryFailure): void {
  const { reason } = failure
  if (reason === 'outcome_unknown') {
    toast.warning(
      translate(
        'components.agentSessionFork.carryOutcomeUnknown',
        'The workspace was created. The host has not confirmed that copying finished.'
      ),
      {
        description: translate(
          'components.agentSessionFork.carryStartupPaused',
          'The agent was not started. Check the workspace on its host before opening it.'
        )
      }
    )
    return
  }
  toast.warning(
    reason === 'partially_applied'
      ? translate(
          'components.agentSessionFork.carryUncertain',
          'The workspace was created. Review its changes before starting the agent.'
        )
      : translate(
          'components.agentSessionFork.carryFailed',
          'The workspace was created, but its uncommitted changes could not be copied.'
        ),
    {
      description:
        reason === 'base_mismatch'
          ? translate(
              'components.agentSessionFork.carryBaseChanged',
              'The source moved to a different commit.'
            )
          : reason === 'target_dirty'
            ? translate(
                'components.agentSessionFork.carryCollision',
                'The destination already contains changes at the same paths.'
              )
            : reason === 'too_large'
              ? translate(
                  'components.agentSessionFork.carryTooLarge',
                  'There are too many untracked files, or they exceed 200 MB.'
                )
              : reason === 'source_snapshot_failed'
                ? translate(
                    'components.agentSessionFork.carrySourceSnapshotFailed',
                    'Git could not capture the source changes. Stage any intent-to-add files fully or unstage them, then retry.'
                  )
                : reason === 'worktree_unavailable'
                  ? translate(
                      'components.agentSessionFork.carryWorktreeUnavailable',
                      'The host could not open both worktrees in the same repository.'
                    )
                  : undefined
    }
  )
}

const forksInFlight = new Set<string>()

export async function createWorkspaceAgentFork(
  ref: WorkspaceForkSource,
  options: WorkspaceAgentForkOptions,
  onPhase: (phase: WorkspaceAgentForkPhase) => void
): Promise<string | null> {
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
    return await createForkOnSource(source, options, onPhase)
  } finally {
    forksInFlight.delete(key)
  }
}

async function createForkOnSource(
  source: NonNullable<ReturnType<typeof resolveWorkspaceForkSource>>,
  options: WorkspaceAgentForkOptions,
  onPhase: (phase: WorkspaceAgentForkPhase) => void
): Promise<string | null> {
  onPhase('preparing')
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

  const setup = await confirmWorkspaceSetupDecision(
    useAppStore.getState,
    source.repo.id,
    'inherit',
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
  onPhase('creating')
  const created = await useAppStore
    .getState()
    .createWorktree(
      source.repo.id,
      options.name,
      baseBranch,
      setup.setupDecision,
      undefined,
      options.launchSource,
      undefined,
      undefined,
      undefined,
      undefined,
      native?.session.agent ??
        (conversation.kind === 'transcript' ? (conversation.fork.agent ?? undefined) : undefined),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      options.base === undefined ? current.branch?.replace(/^refs\/heads\//, '') : undefined,
      {
        executionHostId: source.hostId,
        ...(parent ? { parentWorktreeId: source.worktree.id } : {}),
        ...pickApprovedSetupHashes(setup)
      }
    )
  const childId = created.worktree.id
  if (options.carry && options.base === undefined) {
    onPhase('copying')
    const carried = await carryWorkspaceForkChanges(source, childId)
    if (!carried.ok) {
      notifyCarryFailure(carried)
      if (carried.reason === 'outcome_unknown' || carried.reason === 'partially_applied') {
        return childId
      }
    }
  }
  onPhase('starting')
  const activation = {
    executionHostId: source.hostId,
    sidebarRevealBehavior: 'auto',
    ...(created.setup && setup.trustDecision === 'run' ? { setup: created.setup } : {}),
    ...(created.defaultTabs
      ? {
          defaultTabs:
            setup.trustDecision === 'skip'
              ? { ...created.defaultTabs, runCommands: false }
              : created.defaultTabs
        }
      : {})
  } satisfies NonNullable<Parameters<typeof activateAndRevealWorktree>[1]>
  activateAndRevealWorktree(childId, {
    ...activation,
    providesInitialSurface: conversation.kind !== 'none'
  })
  try {
    if (native) {
      const owner = captureAiVaultCliForkOwner(native.session.executionHostId)
      const settings = await readAiVaultCliForkLaunchSettings({
        owner,
        localSettings: useAppStore.getState().settings
      })
      const startup = buildAiVaultCliForkStartupForWorktree({
        state: useAppStore.getState(),
        worktreeId: childId,
        session: native.session,
        copied: false,
        owner,
        settings
      })
      if (!startup) {
        throw new Error('Fork startup unavailable')
      }
      const launch = launchAiVaultSessionInNewTab({
        ...startup,
        agent: native.session.agent,
        worktreeId: childId
      })
      if (launch.tabId === null && (await launch.runtimeLaunch).status !== 'created') {
        throw new Error('The host did not open the terminal')
      }
    } else if (conversation.kind === 'transcript') {
      await launchTerminalTranscriptFork(conversation.fork, source.repo, created.worktree)
    }
  } catch (error) {
    console.warn('[workspace-fork] opening the conversation', error)
    activateAndRevealWorktree(childId, {
      executionHostId: source.hostId,
      sidebarRevealBehavior: 'auto'
    })
    toast.warning(
      translate(
        'components.agentSessionFork.launchFailed',
        'The workspace was created. The agent did not start.'
      )
    )
  }
  return childId
}
