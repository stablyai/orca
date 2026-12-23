import type { z } from 'zod'
import { cutBotGroupThreadTitle, type BotGroupMessage } from '../../shared/bots/bot-group-schema'
import { botGroupRoom, type BotGroup, type BotGroupRenameThread } from '../../shared/bots/bot-group'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { botGroupMessageSummary } from './bot-group-attachments'
import type { BotGroupRuntime } from './bot-group-runtime'
import { hasStructuredChatPromptText } from '../../shared/agent-session/requests/structured-agent-session-first-prompt'
import { stripSentImagePromptMarkers } from '../../shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { LOCAL_COMMIT_MESSAGE_HOST_KEY } from '../../shared/source-control/ai/generation/commit-message-host-key'
import { resolveSourceControlActionRecipe } from '../../shared/source-control/ai/source-control-ai-operation-policy'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { resolveGenerationTarget } from '../agent-hooks/first-work/first-work-generation-target'
import { firstWorkGenerationRuntime } from '../agent-hooks/first-work/first-work-generation-runtime'
import { isHostShuttingDown } from '../startup/quit/host-shutdown-state'

const pendingTitles = new WeakMap<BotGroupRuntime, Map<string, symbol>>()

/** A thread's own name, which its first post then keeps. Like that name, it is no roster change,
 *  so the revision stays and posts composed before it still send. */
export function renameBotGroupThread(
  groups: BotGroupRuntime,
  input: z.infer<typeof BotGroupRenameThread>
): Promise<BotGroup> {
  return runKeyedSerializedOperation(groups.queues, input.groupId, async () => {
    const previous = groups.store.get(input.groupId)
    // Refuses a thread that is no longer in the group.
    botGroupRoom(previous, input.threadId)
    pendingTitles.get(groups)?.delete(input.threadId)
    const group: BotGroup = {
      ...previous,
      threads: previous.threads?.map((thread) =>
        thread.id === input.threadId ? { ...thread, title: input.title } : thread
      )
    }
    groups.store.put(group)
    groups.changed(input.groupId)
    return group
  })
}

/** A thread is named by its first post, cut to one line, unless its owner named it first. */
export function titleThread(
  groups: BotGroupRuntime,
  threadId: string,
  message: BotGroupMessage
): Promise<void> | undefined {
  const group = groups.store.get(message.groupId)
  if (group.threads?.find((thread) => thread.id === threadId)?.title) {
    return
  }
  const title = cutBotGroupThreadTitle(botGroupMessageSummary(message))
  const titled = {
    ...group,
    threads: group.threads?.map((thread) =>
      thread.id === threadId ? { ...thread, title } : thread
    )
  }
  groups.store.put(titled)
  groups.named(titled)
  const firstPrompt = stripSentImagePromptMarkers(message.text, message.images?.length ?? 0).trim()
  return hasStructuredChatPromptText(firstPrompt)
    ? generateThreadTitle(groups, group, threadId, title, firstPrompt)
    : undefined
}

async function generateThreadTitle(
  groups: BotGroupRuntime,
  group: BotGroup,
  threadId: string,
  seed: string,
  firstPrompt: string
): Promise<void> {
  const runs = pendingTitles.get(groups) ?? new Map<string, symbol>()
  pendingTitles.set(groups, runs)
  const run = Symbol(threadId)
  const current = () => runs.get(threadId) === run
  const canApply = () =>
    current() &&
    !isHostShuttingDown() &&
    groups.ownsDatabase() &&
    groups.runtime.requireStore().getSettings().nativeChatAutoName !== false &&
    groups.db.botGroupExists(group.id)
  runs.set(threadId, run)
  try {
    const runtime = groups.runtime
    const store = runtime.requireStore()
    const settings = store.getSettings()
    const recipe = resolveSourceControlActionRecipe({ settings, actionId: 'conversationName' })
    if (!canApply() || (!recipe.agentId && !recipe.agentArgs?.trim())) {
      return
    }
    const worktreeId = folderWorkspaceKey(group.folderWorkspaceId)
    const workspace = await runtime.resolveRuntimeFileTarget(`id:${worktreeId}`)
    if (
      workspace.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
      firstWorkGenerationRuntime(store, worktreeId).kind !== 'host'
    ) {
      return
    }
    const { generateConversationNameFromContext, resolveCommitMessageSettings } =
      await import('../text-generation/commit-message-text-generation')
    const resolved = resolveCommitMessageSettings(
      settings,
      LOCAL_COMMIT_MESSAGE_HOST_KEY,
      'conversationName',
      null
    )
    if (!resolved.ok || !canApply()) {
      return
    }
    const target = await resolveGenerationTarget(
      { worktreeId, cwd: workspace.worktree.path },
      resolved.params.agentId,
      {
        getAgentEnvResolvers: () => runtime.getCommitMessageAgentEnvironmentResolvers(),
        getGenerationRuntime: () => ({ kind: 'host' })
      }
    )
    if (!target || !canApply()) {
      return
    }
    const result = await generateConversationNameFromContext(
      { firstPrompt },
      resolved.params,
      target,
      canApply
    )
    if (!result.success) {
      if (!result.canceled) {
        console.warn('[bot-groups] naming a thread failed', result.error)
      }
      return
    }
    const title = cutBotGroupThreadTitle(result.name)
    if (!title || !canApply()) {
      return
    }
    await runKeyedSerializedOperation(groups.queues, group.id, async () => {
      if (!canApply()) {
        return
      }
      const previous = groups.store.get(group.id)
      if (previous.threads?.find((thread) => thread.id === threadId)?.title !== seed) {
        return
      }
      const saved = {
        ...previous,
        threads: previous.threads?.map((thread) =>
          thread.id === threadId ? { ...thread, title } : thread
        )
      }
      groups.store.put(saved)
      groups.changed(group.id)
      groups.named(saved)
    })
  } catch (error) {
    console.warn('[bot-groups] generating a thread title failed', error)
  } finally {
    if (current()) {
      runs.delete(threadId)
    }
  }
}
