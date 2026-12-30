import { useMemo } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import { useAppStore } from '@/store'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { ensureWorktreeHasInitialTerminal } from '@/lib/workspace/activation/initial-surface/worktree-initial-terminal-seeding'
import { mountCreatedWorktreeStartupTabsInBackground } from '@/lib/workspace/creation/worktree-creation-background-mount'
import {
  createForkWorktree,
  forkCreationHostId,
  forkableWorktreeBranch,
  forkWorkspaceName,
  isForkableGitWorktree
} from '@/lib/workspace/creation/fork-worktree'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { slugifyForWorkspaceName } from '#shared/workspace/naming/workspace-name'
import type { NativeChatForkRowAction } from './use-native-chat-fork'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { agentReferenceNote } from '#shared/orchestration/mailbox/orchestration-agent-reference'
import { resolveStructuredSessionOrcaSessionId } from '@/runtime/native-chat/orchestration/structured-session-orca-session-id'
import { useWorktreeRuntimeTarget } from '@/runtime/rpc/targets/use-worktree-runtime-target'
import { runtimeRpcTargetForAuthorityKey } from '@/runtime/rpc/targets/runtime-client-target'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { AGENT_SESSION_CREATE_FORK_WORKTREE_RUNTIME_CAPABILITY } from '#shared/agent-session/lifecycle/operations/agent-session-create-capabilities'

/** How the fork runs: a worktree you drive, or a background subagent that reports back to this chat. */
export type NativeChatWorktreeForkMode = 'worktree' | 'subagent'

/** Where a fork's new worktree branches from: the project's main branch, or the source's own branch. */
export type NativeChatWorktreeForkBase = 'main' | 'current'

/** The source a fork copies, read once from one worktree record so its host and branch always agree. */
export type NativeChatWorktreeForkSource = {
  hostId?: ExecutionHostId
  repoId: string
  displayName: string
  /** Null for a detached checkout, which can still fork from the project's default base. */
  branch: string | null
}

/** The source worktree when it can be forked into a sibling worktree; null otherwise. */
export function nativeChatWorktreeForkSource(
  sourceWorktreeId: string
): NativeChatWorktreeForkSource | null {
  const state = useAppStore.getState()
  // The host first: the same worktree ID can name a checkout on several hosts, each on its own branch.
  const hostId = forkCreationHostId(state, sourceWorktreeId)
  const worktree = state.getKnownWorktreeById(sourceWorktreeId, hostId)
  const repo = worktree ? state.repos.find((entry) => entry.id === worktree.repoId) : undefined
  if (!worktree || !isForkableGitWorktree(worktree, repo, sourceWorktreeId)) {
    return null
  }
  return {
    ...(hostId ? { hostId } : {}),
    repoId: worktree.repoId,
    displayName: worktree.displayName,
    branch: forkableWorktreeBranch(worktree, repo, sourceWorktreeId)
  }
}

/** Whether a menu should offer forking this worktree's chats: a git worktree whose host can fork into another.
 *  A sidebar row names its host, since the same worktree ID can exist on several. */
export function useNativeChatWorktreeForkOffered(
  worktreeId: string,
  executionHostId?: ExecutionHostId,
  runtimeOwnerEnvironmentId?: string
): boolean {
  const ownerTarget = useWorktreeRuntimeTarget(worktreeId)
  // An SSH row a paired server lists has no target of its own; that server reaches it.
  const rowTarget = useMemo(
    () =>
      executionHostId
        ? (runtimeRpcTargetForAuthorityKey(executionHostId) ??
          (runtimeOwnerEnvironmentId
            ? { kind: 'environment' as const, environmentId: runtimeOwnerEnvironmentId }
            : null))
        : null,
    [executionHostId, runtimeOwnerEnvironmentId]
  )
  const host = useStructuredAgentSessionHostCapabilityState(
    executionHostId ? rowTarget : ownerTarget,
    AGENT_SESSION_CREATE_FORK_WORKTREE_RUNTIME_CAPABILITY
  )
  // Selected from the store, so a worktree Git refresh adds later shows the menu.
  const forkable = useAppStoreFields(
    [
      'worktreesByRepo',
      'folderWorkspaces',
      'repos',
      'projectGroups',
      'detectedWorktreesByRepo',
      'floatingWorkspacePath'
    ],
    (state) => {
      const worktree = findKnownWorktreeById(state, worktreeId, executionHostId)
      const repo = worktree ? state.repos.find((entry) => entry.id === worktree.repoId) : undefined
      return isForkableGitWorktree(worktree, repo, worktreeId)
    }
  )
  return host === 'supported' && forkable
}

/** The name a fork gets and where it should land, as the dialog shows it before confirming. */
export type NativeChatWorktreeForkPlan = {
  name: string
  displayName: string
}

function shortBranch(ref: string): string {
  return ref.replace(/^refs\/heads\//, '')
}

/** The next free `<source>-fork`, `-fork-2`… among the project's worktrees, titled `Fork N of <source>`. */
export function nativeChatWorktreeForkPlan(
  source: NativeChatWorktreeForkSource
): NativeChatWorktreeForkPlan {
  const sourceTitle = source.displayName || (source.branch ? shortBranch(source.branch) : '')
  const taken = new Set(
    (selectWorktreesByRepo(useAppStore.getState())[source.repoId] ?? []).flatMap((worktree) => [
      worktree.path.split(/[\\/]/).at(-1) ?? '',
      (worktree.branch ? shortBranch(worktree.branch) : '').split('/').at(-1) ?? ''
    ])
  )
  const base = forkWorkspaceName(sourceTitle)
  // Trim the base so the suffix survives the name's 48-character limit.
  const candidate = (index: number): string =>
    index === 1
      ? base
      : slugifyForWorkspaceName(`${base.slice(0, 47 - String(index).length)}-${index}`)
  let index = 1
  while (taken.has(candidate(index))) {
    index += 1
  }
  return {
    name: candidate(index),
    displayName:
      index === 1
        ? translate(
            'auto.components.terminal.pane.terminal.agent.session.fork.displayName',
            'Fork of {{name}}',
            { name: sourceTitle }
          )
        : translate(
            'components.native-chat.fork.worktree.displayNameNumbered',
            'Fork {{number}} of {{name}}',
            {
              number: index,
              name: sourceTitle
            }
          )
  }
}

/** What the subagent is asked to do, plus where to send its report: back into this chat. */
async function subagentFirstMessage(
  task: string,
  report: { target: RuntimeClientTarget; sessionId: string; label: string }
): Promise<string> {
  // Null only for a chat without an Orca session id, which has no address to report to.
  const address = await resolveStructuredSessionOrcaSessionId(report.target, report.sessionId)
  return address
    ? `${task}\n\nWork on this on your own. When you are done, report what you did and found to the chat you were forked from.\n${agentReferenceNote(report.label, address)}`
    : task
}

/** Creates the fork's worktree, nested under its source, then opens the copied chat there.
 *  A subagent starts on its task in the background and you stay in this chat; the source is never touched. */
export async function runNativeChatWorktreeFork(input: {
  sourceWorktreeId: string
  /** The source as the dialog opened, so a later focus change never moves the fork or its branch. */
  source: NativeChatWorktreeForkSource | null
  base: NativeChatWorktreeForkBase
  agent: TuiAgent
  throughItemId: string
  request: NativeChatForkRowAction['request']
  name?: string
  displayName?: string
  mode?: NativeChatWorktreeForkMode
  /** Your message, left unsent in the fork's composer. */
  draft?: string
  /** With mode subagent: its task, and the chat it reports back to. */
  subagent?: { task: string; target: RuntimeClientTarget; sessionId: string; label: string }
}): Promise<boolean> {
  const worktree = input.source
  if (!worktree) {
    toast.error(
      translate(
        'components.native-chat.fork.worktree.notGit',
        'This chat’s workspace is not a git worktree, so it can’t fork into a new one.'
      )
    )
    return false
  }
  const subagent = input.mode === 'subagent' ? input.subagent : undefined
  // Before the worktree exists, so a subagent never starts without its way to report back.
  let question: string | undefined
  if (subagent) {
    try {
      question = await subagentFirstMessage(subagent.task, subagent)
    } catch (error) {
      toast.error(
        translate(
          'components.native-chat.fork.worktree.reportAddressFailed',
          'Couldn’t find this chat’s address for the subagent to report back to'
        ),
        { description: error instanceof Error ? error.message : undefined }
      )
      return false
    }
  }
  let created: Awaited<ReturnType<typeof createForkWorktree>>
  try {
    created = await createForkWorktree({
      sourceWorktreeId: input.sourceWorktreeId,
      ...(worktree.hostId ? { executionHostId: worktree.hostId } : {}),
      repoId: worktree.repoId,
      sourceName: worktree.displayName || (worktree.branch ?? ''),
      sourceDisplayName: worktree.displayName,
      ...(input.base === 'current' && worktree.branch ? { baseBranch: worktree.branch } : {}),
      ...(input.name ? { name: input.name } : {}),
      ...(input.displayName ? { displayName: input.displayName } : {}),
      agent: input.agent,
      source: 'chat_fork',
      nestUnderSource: true
    })
  } catch (error) {
    toast.error(
      translate(
        'components.native-chat.fork.worktree.createFailed',
        'Couldn’t create the worktree'
      ),
      { description: error instanceof Error ? error.message : undefined }
    )
    return false
  }
  if (!created) {
    return false
  }
  const createdWorktree = created.worktree
  toast.message(
    translate('components.native-chat.fork.worktree.created', 'Created {{name}}', {
      name: createdWorktree.displayName
    }),
    {
      description: `${createdWorktree.path}${createdWorktree.branch ? ` · ${shortBranch(createdWorktree.branch)}` : ''}`
    }
  )
  const { setup } = created
  // The same worktree ID can exist on another host, so the fork's own host is always named.
  const destinationHostId = createdWorktree.hostId ?? worktree.hostId
  if (!subagent) {
    activateAndRevealWorktree(createdWorktree.id, {
      sidebarRevealBehavior: 'auto',
      ...(destinationHostId ? { executionHostId: destinationHostId } : {}),
      ...(setup ? { setup } : {})
    })
  } else if (setup) {
    // A background subagent leaves you here, so its setup runs in a tab that is never shown.
    ensureWorktreeHasInitialTerminal(
      useAppStore.getState(),
      createdWorktree.id,
      undefined,
      setup,
      undefined,
      undefined,
      {
        activateCreatedTabs: false,
        callerProvidesSurface: true,
        ...(destinationHostId ? { executionHostId: destinationHostId } : {})
      }
    )
    mountCreatedWorktreeStartupTabsInBackground(createdWorktree.id)
  }
  const draft = subagent ? undefined : input.draft
  const outcome = await input.request(
    input.throughItemId,
    question !== undefined ? { question } : undefined,
    { worktreeId: createdWorktree.id },
    ...(draft ? [draft] : [])
  )
  // The dialog closes either way, so a task that never went out stays copyable.
  const taskAction =
    subagent && (outcome === undefined || outcome.question === 'failed')
      ? {
          action: {
            label: translate('components.native-chat.fork.worktree.copyTask', 'Copy task'),
            onClick: () =>
              void copyClipboardText({
                text: subagent.task,
                failureMessage: translate(
                  'components.native-chat.fork.worktree.copyTaskFailed',
                  'Couldn’t copy the task'
                )
              })
          }
        }
      : undefined
  // A launch failure is already reported; a fork that never started says so here.
  if (outcome === undefined) {
    toast.error(
      translate(
        'components.native-chat.fork.worktree.forkNotStarted',
        'The worktree was created, but the chat could not be forked into it.'
      ),
      taskAction
    )
  } else if (taskAction) {
    toast.message(
      translate(
        'components.native-chat.fork.worktree.taskNotSent',
        'The subagent’s task wasn’t sent'
      ),
      taskAction
    )
  }
  // The worktree exists now, so the dialog is done: retrying would create a second one.
  return true
}
