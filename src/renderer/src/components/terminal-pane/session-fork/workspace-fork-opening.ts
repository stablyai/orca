import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import { sequenceStartupAfterSetup } from '@/lib/workspace/activation/initial-surface/worktree-initial-terminal-seeding'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import {
  buildAiVaultCliForkStartupForWorktree,
  captureAiVaultCliForkOwner,
  readAiVaultCliForkLaunchSettings
} from '@/lib/agent-session/resume/history/ai-vault-session-fork-startup'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { getLocalProjectExecutionRuntimeContext } from '@/runtime/hosts/preflight/local-preflight-context'
import {
  dispatchCreatedWorkspaceAgentLaunch,
  type CreatedWorkspaceOtherOwner
} from '@/runtime/window-ownership/window-ownership-created-elsewhere-toast'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import type { OwnershipSessionForkLaunchPayload } from '#shared/window-ownership/window-ownership-agent-launch'
import type {
  WorktreeDefaultTabsLaunch,
  WorktreeSetupLaunch
} from '#shared/worktree/creation/launch-types'
import type { Worktree } from '#shared/worktree/types'
import {
  copyAgentSessionForkContext,
  type PreparedAgentSessionFork
} from './terminal-agent-session-fork'
import {
  launchCliForkInWindow,
  launchSessionForkInWindow
} from './terminal-agent-session-fork-launch'
import { getForkAgentLaunchPlatform } from './terminal-agent-session-fork-launch-platform'
import type { workspaceForkSessions } from './workspace-fork-sessions'
import type { resolveWorkspaceForkSource } from './workspace-fork-source'

type ForkSession = ReturnType<typeof workspaceForkSessions>[number]['session']
type ForkConversationLaunch = OwnershipSessionForkLaunchPayload['conversation']

type WorkspaceForkOpening = {
  source: NonNullable<ReturnType<typeof resolveWorkspaceForkSource>>
  child: Worktree
  /** The paired host waits for this window before it opens setup and default tabs. */
  terminalsHeld: boolean
  setup?: WorktreeSetupLaunch
  defaultTabs?: WorktreeDefaultTabsLaunch
  session: ForkSession | null
  transcript: PreparedAgentSessionFork | null
  /** Set when the new workspace belongs to another window, which must run everything in it. */
  otherOwner: CreatedWorkspaceOtherOwner | null
}

async function prepareCliFork(
  session: ForkSession,
  worktreeId: string
): Promise<ForkConversationLaunch> {
  const owner = captureAiVaultCliForkOwner(session.executionHostId)
  const settings = await readAiVaultCliForkLaunchSettings({
    owner,
    localSettings: useAppStore.getState().settings
  })
  const startup = buildAiVaultCliForkStartupForWorktree({
    state: useAppStore.getState(),
    worktreeId,
    session,
    copied: false,
    owner,
    settings
  })
  if (!startup) {
    throw new Error('Fork startup unavailable')
  }
  return { kind: 'cli-fork', agent: session.agent, startup }
}

function prepareDraft(
  { source, child }: WorkspaceForkOpening,
  transcript: PreparedAgentSessionFork
): ForkConversationLaunch | null {
  if (!transcript.agent || !transcript.prompt) {
    return null
  }
  const launchPlatform = getForkAgentLaunchPlatform({
    repo: source.repo,
    worktreePath: child.path,
    projectRuntime: getLocalProjectExecutionRuntimeContext(useAppStore.getState(), child.id)
  })
  return {
    kind: 'draft',
    agent: transcript.agent,
    prompt: transcript.prompt,
    ...(launchPlatform ? { launchPlatform } : {})
  }
}

type ForkLaunch = Pick<WorkspaceForkOpening, 'setup' | 'defaultTabs'> & {
  conversation: ForkConversationLaunch | null
}

function holdAgentUntilSetup(launch: ForkLaunch): ForkLaunch {
  const { conversation, setup } = launch
  if (conversation?.kind !== 'cli-fork' || setup?.waitForAgentStartup !== true) {
    return launch
  }
  const sequenced = sequenceStartupAfterSetup(conversation.startup, setup, conversation.agent)
  return {
    ...launch,
    conversation: { ...conversation, startup: sequenced.startup },
    setup: sequenced.setup
  }
}

function notifyTerminalsUnconfirmed(detail?: string): void {
  toast.warning(
    translate(
      'components.agentSessionFork.terminalsUnconfirmed',
      'Setup or some tabs may not have started in the new workspace.'
    ),
    { description: detail }
  )
}

/** Has a paired host open the terminals it held back. */
async function startHeldTerminals(
  { source, child }: WorkspaceForkOpening,
  { conversation, setup, defaultTabs }: ForkLaunch
): Promise<void> {
  const { tabsFailed } = await callRuntimeRpc(
    source.target,
    'worktree.startTerminals',
    {
      worktree: toRuntimeWorktreeSelector(child.id),
      worktreeInstanceId: child.instanceId,
      ...(setup ? { setup } : {}),
      ...(defaultTabs ? { defaultTabs } : {}),
      agentFollows: conversation !== null
    },
    { timeoutMs: 60_000 }
  )
  if (tabsFailed) {
    notifyTerminalsUnconfirmed()
  }
}

async function openInOwnerWindow(
  opening: WorkspaceForkOpening,
  target: CreatedWorkspaceOtherOwner,
  { conversation, setup, defaultTabs }: ForkLaunch
): Promise<void> {
  const requestId = createNonSecureContextUuid()
  const repoId = opening.source.repo.id
  const surfaces = { ...(setup ? { setup } : {}), ...(defaultTabs ? { defaultTabs } : {}) }
  if (conversation) {
    await dispatchCreatedWorkspaceAgentLaunch({
      requestId,
      target,
      ...(conversation.kind === 'draft' ? { recoverablePrompt: conversation.prompt } : {}),
      payload: { kind: 'session-fork', repoId, ...surfaces, conversation }
    })
    return
  }
  if (setup || defaultTabs) {
    await dispatchCreatedWorkspaceAgentLaunch({
      requestId,
      target,
      payload: {
        kind: 'worktree-creation',
        creationId: requestId,
        repoId,
        agent: null,
        structuredLaunch: false,
        quickPrompt: '',
        ...surfaces
      }
    })
  }
}

function revealFork(
  { source, child }: WorkspaceForkOpening,
  options?: Parameters<typeof activateAndRevealWorktree>[1]
): void {
  activateAndRevealWorktree(child.id, {
    executionHostId: source.hostId,
    sidebarRevealBehavior: 'auto',
    ...options
  })
}

async function openHere(
  opening: WorkspaceForkOpening,
  { conversation, setup, defaultTabs }: ForkLaunch
): Promise<void> {
  const { source, child, transcript } = opening
  revealFork(opening, {
    ...(setup ? { setup } : {}),
    ...(defaultTabs ? { defaultTabs } : {}),
    providesInitialSurface: conversation !== null
  })
  if (!conversation) {
    return
  }
  try {
    if (conversation.kind === 'cli-fork') {
      const { agent, startup } = conversation
      await launchCliForkInWindow({ worktreeId: child.id, agent, startup, activate: true })
    } else {
      await launchSessionForkInWindow({
        requestId: createNonSecureContextUuid(),
        worktreeId: child.id,
        executionHostId: source.hostId,
        agent: conversation.agent,
        prompt: conversation.prompt,
        launchPlatform: conversation.launchPlatform,
        activate: true,
        focusSource: transcript?.focusSource
      }).completion
    }
  } catch (error) {
    revealFork(opening)
    throw error
  }
}

async function prepareConversation(
  opening: WorkspaceForkOpening
): Promise<ForkConversationLaunch | null> {
  const { child, session, transcript } = opening
  return session
    ? prepareCliFork(session, child.id)
    : transcript
      ? prepareDraft(opening, transcript)
      : null
}

/** Runs a created fork's setup, default tabs and conversation in the window that owns it. */
export async function openWorkspaceFork(opening: WorkspaceForkOpening): Promise<void> {
  const { transcript, otherOwner, setup, defaultTabs } = opening
  try {
    let conversation: ForkConversationLaunch | null = null
    let unavailable: Error | null = null
    try {
      conversation = await prepareConversation(opening)
    } catch (error) {
      // Setup and tabs still open without the conversation.
      unavailable = error instanceof Error ? error : new Error(String(error))
    }
    let launch = holdAgentUntilSetup({ conversation, setup, defaultTabs })
    if (opening.terminalsHeld) {
      try {
        await startHeldTerminals(opening, launch)
      } catch (error) {
        const failure = error instanceof Error ? error : new Error(String(error))
        notifyTerminalsUnconfirmed(failure.message)
        // An agent that waits for setup would wait forever.
        if (launch.conversation !== conversation) {
          unavailable = failure
          launch = { conversation: null }
        }
      }
      launch = { conversation: launch.conversation }
    }
    await (otherOwner ? openInOwnerWindow(opening, otherOwner, launch) : openHere(opening, launch))
    if (unavailable) {
      throw unavailable
    }
    if (transcript?.prompt && !transcript.agent) {
      await copyAgentSessionForkContext(transcript)
    }
  } catch (error) {
    console.warn('[workspace-fork] opening the conversation', error)
    toast.warning(
      translate(
        'components.agentSessionFork.launchFailed',
        'The workspace was created. The agent did not start.'
      ),
      { description: error instanceof Error ? error.message : undefined }
    )
  }
}
