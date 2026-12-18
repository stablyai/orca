import type { BotGroup, BotGroupMessage } from '../../shared/bots/bot-group'
import { cutBotGroupThreadTitle } from '../../shared/bots/bot-group-schema'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { hasStructuredChatPromptText } from '../../shared/agent-session/requests/structured-agent-session-first-prompt'
import { stripSentImagePromptMarkers } from '../../shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { LOCAL_COMMIT_MESSAGE_HOST_KEY } from '../../shared/source-control/ai/generation/commit-message-host-key'
import { resolveSourceControlActionRecipe } from '../../shared/source-control/ai/source-control-ai-operation-policy'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { resolveGenerationTarget } from '../agent-hooks/first-work/first-work-generation-target'
import type { BotGroupRuntime } from './bot-group-runtime'
import { botGroupMessageSummary } from './bot-group-attachments'

type GenerateThreadTitle = (shouldExecute: () => boolean) => Promise<string | null>
type ThreadTitleEnabled = () => boolean

// Keyed by the runtime's queue map, so each host's runtime has its own pending runs.
const pendingRuns = new WeakMap<Map<string, Promise<void>>, Map<string, symbol>>()

function runsOf(groups: Pick<BotGroupRuntime, 'queues'>): Map<string, symbol> {
  let runs = pendingRuns.get(groups.queues)
  if (!runs) {
    runs = new Map()
    pendingRuns.set(groups.queues, runs)
  }
  return runs
}

/** A thread is named by its first post unless its owner named it first; a configured naming agent may replace that seed. */
export function seedBotGroupThreadTitle(
  groups: BotGroupRuntime,
  threadId: string,
  message: BotGroupMessage
): void {
  const group = groups.store.get(message.groupId)
  if (group.threads?.find((thread) => thread.id === threadId)?.title) {
    return
  }
  const summary = botGroupMessageSummary(message)
  const title = cutBotGroupThreadTitle(summary)
  const titled = {
    ...group,
    threads: group.threads?.map((thread) =>
      thread.id === threadId ? { ...thread, title } : thread
    )
  }
  groups.store.put(titled)
  groups.named(titled)
  const prose = stripSentImagePromptMarkers(message.text, message.images?.length ?? 0).trim()
  // An image-only post's file name or count is no prompt to name a chat from.
  if (hasStructuredChatPromptText(prose)) {
    void retitleBotGroupThread(groups, message.groupId, threadId, title, prose)
  }
}

/** An owner's rename wins over a pending generated title, even when it repeats the seed. */
export function dropPendingThreadTitle(
  groups: Pick<BotGroupRuntime, 'queues'>,
  groupId: string,
  threadId: string
): void {
  runsOf(groups).delete(`${groupId}:${threadId}`)
}

/** Replaces a new thread's first-post seed with a generated title, unless the owner renamed it meanwhile. */
export async function retitleBotGroupThread(
  groups: BotGroupRuntime,
  groupId: string,
  threadId: string,
  seed: string,
  firstPrompt: string,
  generate: GenerateThreadTitle = configuredThreadTitle(groups, groupId, firstPrompt),
  enabled: ThreadTitleEnabled = () =>
    groups.runtime.requireStore().getSettings().nativeChatAutoName !== false
): Promise<void> {
  const key = `${groupId}:${threadId}`
  const run = Symbol(key)
  const runs = runsOf(groups)
  runs.set(key, run)
  const current = () => runs.get(key) === run
  const canApply = () => current() && enabled()
  try {
    const generated = await generate(canApply)
    const title = generated ? cutBotGroupThreadTitle(generated) : ''
    if (!title || !canApply()) {
      return
    }
    await runKeyedSerializedOperation(groups.queues, groupId, async () => {
      const previous = groups.store.get(groupId)
      const thread = previous.threads?.find((entry) => entry.id === threadId)
      if (!canApply() || thread?.title !== seed) {
        return
      }
      const group: BotGroup = {
        ...previous,
        threads: previous.threads?.map((entry) =>
          entry.id === threadId ? { ...entry, title } : entry
        )
      }
      groups.store.put(group)
      groups.changed(groupId)
      groups.named(group)
    })
  } catch (error) {
    console.warn('[bot-groups] generating a thread title failed', error)
  } finally {
    if (current()) {
      runs.delete(key)
    }
  }
}

/** Explicit naming agent only: a room has several member agents, and #58615 made default naming opt-in. */
function configuredThreadTitle(
  groups: BotGroupRuntime,
  groupId: string,
  firstPrompt: string
): GenerateThreadTitle {
  return async (shouldExecute) => {
    const runtime = groups.runtime
    const settings = runtime.requireStore().getSettings()
    const recipe = resolveSourceControlActionRecipe({ settings, actionId: 'conversationName' })
    if (settings.nativeChatAutoName === false || (!recipe.agentId && !recipe.agentArgs?.trim())) {
      return null
    }
    const worktreeId = folderWorkspaceKey(groups.store.get(groupId).folderWorkspaceId)
    const workspace = await runtime.resolveRuntimeFileTarget(`id:${worktreeId}`)
    if (workspace.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
      return null
    }
    const { generateConversationNameFromContext, resolveCommitMessageSettings } =
      await import('../text-generation/commit-message-text-generation')
    const resolved = resolveCommitMessageSettings(
      settings,
      LOCAL_COMMIT_MESSAGE_HOST_KEY,
      'conversationName',
      null
    )
    if (!resolved.ok) {
      return null
    }
    const target = await resolveGenerationTarget(
      { worktreeId, cwd: workspace.worktree.path },
      resolved.params.agentId,
      {
        getAgentEnvResolvers: () => runtime.getCommitMessageAgentEnvironmentResolvers(),
        getGenerationRuntime: () => ({ kind: 'host' })
      }
    )
    if (!target) {
      return null
    }
    const result = await generateConversationNameFromContext(
      { firstPrompt },
      resolved.params,
      target,
      shouldExecute
    )
    if (!result.success && !result.canceled) {
      console.warn('[bot-groups] naming a thread failed', result.error)
    }
    return result.success ? result.name : null
  }
}
