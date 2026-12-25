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
import { getLocalProjectExecutionRuntimeContext } from '@/runtime/hosts/preflight/local-preflight-context'
import {
  dispatchCreatedWorkspaceAgentLaunch,
  type CreatedWorkspaceOtherOwner
} from '@/runtime/window-ownership/window-ownership-created-elsewhere-toast'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { OwnershipSessionForkLaunchPayload } from '../../../../../shared/window-ownership/window-ownership-agent-launch'
import type {
  WorktreeDefaultTabsLaunch,
  WorktreeSetupLaunch
} from '../../../../../shared/worktree/creation/launch-types'
import type { Worktree } from '../../../../../shared/worktree/types'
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

function holdAgentUntilSetup(
  conversation: ForkConversationLaunch | null,
  setup: WorktreeSetupLaunch | undefined
): { conversation: ForkConversationLaunch | null; setup?: WorktreeSetupLaunch } {
  if (conversation?.kind !== 'cli-fork' || setup?.waitForAgentStartup !== true) {
    return { conversation, setup }
  }
  const sequenced = sequenceStartupAfterSetup(conversation.startup, setup)
  return {
    conversation: { ...conversation, startup: sequenced.startup },
    setup: sequenced.setup
  }
}

async function dispatchToOwnerWindow(
  opening: WorkspaceForkOpening,
  target: CreatedWorkspaceOtherOwner,
  prepared: ForkConversationLaunch | null
): Promise<void> {
  const { defaultTabs } = opening
  const { conversation, setup } = holdAgentUntilSetup(prepared, opening.setup)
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

async function openInOwnerWindow(
  opening: WorkspaceForkOpening,
  target: CreatedWorkspaceOtherOwner,
  prepareConversation: () => Promise<ForkConversationLaunch | null>
): Promise<void> {
  let prepared: ForkConversationLaunch | null
  try {
    prepared = await prepareConversation()
  } catch (error) {
    // Setup and tabs still run when only the conversation is unavailable.
    await dispatchToOwnerWindow(opening, target, null)
    throw error
  }
  await dispatchToOwnerWindow(opening, target, prepared)
}

async function openHere(
  opening: WorkspaceForkOpening,
  prepareConversation: () => Promise<ForkConversationLaunch | null>
): Promise<void> {
  const { source, child, defaultTabs, transcript } = opening
  const reveal = { executionHostId: source.hostId, sidebarRevealBehavior: 'auto' } as const
  const open = (setup: WorktreeSetupLaunch | undefined, providesInitialSurface: boolean): void => {
    activateAndRevealWorktree(child.id, {
      ...reveal,
      ...(setup ? { setup } : {}),
      ...(defaultTabs ? { defaultTabs } : {}),
      providesInitialSurface
    })
  }
  let prepared: ForkConversationLaunch | null
  try {
    prepared = await prepareConversation()
  } catch (error) {
    open(opening.setup, false)
    throw error
  }
  const { conversation, setup } = holdAgentUntilSetup(prepared, opening.setup)
  open(setup, conversation !== null)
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
    activateAndRevealWorktree(child.id, reveal)
    throw error
  }
}

/** Runs a created fork's setup, default tabs and conversation in the window that owns it. */
export async function openWorkspaceFork(opening: WorkspaceForkOpening): Promise<void> {
  const { child, session, transcript, otherOwner } = opening
  const prepareConversation = async (): Promise<ForkConversationLaunch | null> =>
    session
      ? prepareCliFork(session, child.id)
      : transcript
        ? prepareDraft(opening, transcript)
        : null
  try {
    await (otherOwner
      ? openInOwnerWindow(opening, otherOwner, prepareConversation)
      : openHere(opening, prepareConversation))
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
