import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import {
  createForkWorktree,
  forkableWorktreeBranch,
  forkDisplayName,
  forkWorkspaceName
} from '@/lib/workspace/creation/fork-worktree'
import { WORKSPACE_NAME_MAX_LENGTH } from '../../../../../../shared/workspace/naming/workspace-name'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import type { NativeChatForkRowAction } from './use-native-chat-fork'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { agentReferenceNote } from '../../../../../../shared/orchestration/mailbox/orchestration-agent-reference'
import { resolveStructuredSessionOrcaSessionId } from '@/runtime/native-chat/orchestration/structured-session-orca-session-id'
import { useWorktreeRuntimeTarget } from '@/runtime/rpc/targets/use-worktree-runtime-target'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { AGENT_SESSION_CREATE_FORK_WORKTREE_RUNTIME_CAPABILITY } from '../../../../../../shared/agent-session/lifecycle/operations/agent-session-create-capabilities'

/** How the fork runs: a worktree you drive, or a background subagent that reports back to this chat. */
export type NativeChatWorktreeForkMode = 'worktree' | 'subagent'

/** Where a fork's new worktree branches from: the project's main branch, or the source's own branch. */
export type NativeChatWorktreeForkBase = 'main' | 'current'

/** The source worktree's branch when it can be forked into a sibling worktree; null otherwise. */
export function nativeChatWorktreeForkSourceBranch(sourceWorktreeId: string): string | null {
  const state = useAppStore.getState()
  const worktree = state.getKnownWorktreeById(sourceWorktreeId)
  const repo = worktree ? state.repos.find((entry) => entry.id === worktree.repoId) : undefined
  return forkableWorktreeBranch(worktree, repo, sourceWorktreeId)
}

/** Whether a menu should offer forking this worktree's chats: a git worktree whose host can fork into another. */
export function useNativeChatWorktreeForkOffered(worktreeId: string): boolean {
  const target = useWorktreeRuntimeTarget(worktreeId)
  const host = useStructuredAgentSessionHostCapabilityState(
    target,
    AGENT_SESSION_CREATE_FORK_WORKTREE_RUNTIME_CAPABILITY
  )
  // Selected from the store, so a branch Git refresh adds later shows the menu.
  const branch = useAppStoreFields(
    [
      'worktreesByRepo',
      'folderWorkspaces',
      'repos',
      'projectGroups',
      'detectedWorktreesByRepo',
      'floatingWorkspacePath'
    ],
    (state) => {
      const worktree = findKnownWorktreeById(state, worktreeId)
      const repo = worktree ? state.repos.find((entry) => entry.id === worktree.repoId) : undefined
      return forkableWorktreeBranch(worktree, repo, worktreeId)
    }
  )
  return host === 'supported' && branch !== null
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
  sourceWorktreeId: string
): NativeChatWorktreeForkPlan | null {
  const state = useAppStore.getState()
  const source = state.getKnownWorktreeById(sourceWorktreeId)
  const branch = nativeChatWorktreeForkSourceBranch(sourceWorktreeId)
  if (!source || !branch) {
    return null
  }
  const sourceTitle = source.displayName || shortBranch(branch)
  const taken = new Set(
    (selectWorktreesByRepo(state)[source.repoId] ?? []).flatMap((worktree) => [
      worktree.path.split(/[\\/]/).at(-1) ?? '',
      (worktree.branch ? shortBranch(worktree.branch) : '').split('/').at(-1) ?? ''
    ])
  )
  const base = forkWorkspaceName(sourceTitle)
  // Within the slug limit, so the window's re-slugified name keeps its number and planned title.
  const candidate = (index: number): string =>
    index === 1
      ? base
      : `${base.slice(0, WORKSPACE_NAME_MAX_LENGTH - `-${index}`.length).replace(/[-._]+$/, '')}-${index}`
  let index = 1
  while (taken.has(candidate(index))) {
    index += 1
  }
  return {
    name: candidate(index),
    displayName:
      index === 1
        ? forkDisplayName(sourceTitle)
        : translate(
            'components.native-chat.fork.worktree.numberedDisplayName',
            'Fork {{number}} of {{name}}',
            { number: index, name: sourceTitle }
          )
  }
}

/** What the subagent is asked to do, plus where to send its report: back into this chat.
 *  Null (already reported) when this chat's address can't be read, so no subagent starts without it. */
export async function nativeChatSubagentFirstMessage(
  task: string,
  report: { target: RuntimeClientTarget; sessionId: string; label: string }
): Promise<string | null> {
  let address: string | null = null
  let failure: string | undefined
  try {
    address = await resolveStructuredSessionOrcaSessionId(report.target, report.sessionId)
  } catch (error) {
    failure = error instanceof Error ? error.message : undefined
  }
  if (address === null) {
    toast.error(
      translate(
        'components.native-chat.fork.subagent.addressFailed',
        'Couldn’t read this chat’s address, so the subagent couldn’t be told where to report back. Try again.'
      ),
      { description: failure }
    )
    return null
  }
  return `${task}\n\nWork on this on your own. When you are done, report what you did and found to the chat you were forked from.\n${agentReferenceNote(report.label, address)}`
}

/** Creates a fork's worktree nested under its source and says so; null (already reported) when it can't. */
export async function createNativeChatForkWorktree(input: {
  sourceWorktreeId: string
  base: NativeChatWorktreeForkBase
  agent: TuiAgent
  name?: string
  displayName?: string
}): Promise<string | null> {
  const state = useAppStore.getState()
  const worktree = state.getKnownWorktreeById(input.sourceWorktreeId)
  const branch = nativeChatWorktreeForkSourceBranch(input.sourceWorktreeId)
  if (!worktree || !branch) {
    toast.error(
      translate(
        'components.native-chat.fork.worktree.notGit',
        'This chat’s workspace is not a git worktree, so it can’t fork into a new one.'
      )
    )
    return null
  }
  let created: Awaited<ReturnType<typeof createForkWorktree>>
  try {
    created = await createForkWorktree({
      sourceWorktreeId: input.sourceWorktreeId,
      repoId: worktree.repoId,
      sourceName: worktree.displayName || branch,
      sourceDisplayName: worktree.displayName,
      ...(input.base === 'current' ? { baseBranch: branch } : {}),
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
    return null
  }
  if (!created) {
    return null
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
  return createdWorktree.id
}

/** Creates the fork's worktree, nested under its source, then opens the copied chat there.
 *  A subagent starts on its task in the background and you stay in this chat; the source is never touched. */
export async function runNativeChatWorktreeFork(input: {
  sourceWorktreeId: string
  base: NativeChatWorktreeForkBase
  agent: TuiAgent
  throughItemId: string
  request: NativeChatForkRowAction['request']
  name?: string
  displayName?: string
  mode?: NativeChatWorktreeForkMode
  /** Your message, left unsent in the fork's composer. */
  draft?: string
  /** The forked chat's name (not the worktree's). */
  chatName?: string
  /** With mode subagent: its task, and the chat it reports back to. */
  subagent?: { task: string; target: RuntimeClientTarget; sessionId: string; label: string }
}): Promise<boolean> {
  const subagent = input.mode === 'subagent' ? input.subagent : undefined
  // Read before the worktree exists, so a failed lookup leaves nothing behind.
  const question = subagent ? await nativeChatSubagentFirstMessage(subagent.task, subagent) : null
  if (subagent && question === null) {
    return false
  }
  const createdId = await createNativeChatForkWorktree(input)
  if (createdId === null) {
    return false
  }
  if (!subagent) {
    activateAndRevealWorktree(createdId, { sidebarRevealBehavior: 'auto' })
  }
  const draft = subagent ? undefined : input.draft
  const side = question === null ? undefined : { question }
  const destination = { worktreeId: createdId }
  const outcome = input.chatName
    ? await input.request(input.throughItemId, side, destination, draft, input.chatName)
    : await input.request(input.throughItemId, side, destination, ...(draft ? [draft] : []))
  // A launch failure is already reported; a fork that never started says so here.
  if (outcome === undefined) {
    toast.error(
      translate(
        'components.native-chat.fork.worktree.forkNotStarted',
        'The worktree was created, but the chat could not be forked into it.'
      )
    )
  }
  // The worktree exists now, so the dialog is done: retrying would create a second one.
  return true
}
