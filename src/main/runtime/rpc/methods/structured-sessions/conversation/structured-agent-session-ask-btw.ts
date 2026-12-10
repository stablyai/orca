import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { resolveAntigravitySessionSlot } from '../../../../../antigravity/antigravity-session-store'
import { SHARE_BY_SESSION } from '../../../../../../shared/bots/bot-share-rpc-methods'
import { AGENT_SESSION_BTW_CLIENT_CAPABILITY } from '../../../../../../shared/agent-session/btw/agent-session-btw-capability'
import { agentSessionRefusalError } from '../../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import {
  AskBtwParams,
  type AskBtwResult
} from '../../../../../../shared/rpc-contract/structured-agent-session/agent-session-btw-params'
import { LOCAL_COMMIT_MESSAGE_HOST_KEY } from '../../../../../../shared/source-control/ai/generation/commit-message-host-key'
import { normalizeSourceControlActionRecipe } from '../../../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import { normalizeSourceControlAiSettings } from '../../../../../../shared/source-control/ai/settings/source-control-ai-settings'
import { resolveSourceControlActionRecipe } from '../../../../../../shared/source-control/ai/source-control-ai-operation-policy'
import {
  buildAgentSessionBtwSnapshot,
  buildBtwQuestionPrompt
} from '../../../../../native-chat/agent-session-wire/observations/agent-session-btw-snapshot'
import { resolveCommitMessageSettings } from '../../../../../text-generation/commit-message-text-generation'
import { runGenerationRequest } from '../../../../../text-generation/agent-generation-request'
import { spawnSourceControlAgent } from '../../../../../text-generation/execution/source-control-agent-launch'
import { cleanAgentAnswer } from '../../../../../text-generation/failures/source-control-agent-failure'
import { resolveHostStructuredAgentLaunchEnvironment } from '../../../../agent-session/launch/structured-agent-launch-support'
import { chatNamingAgentTarget } from '../../../../agent-session/naming/structured-chat-naming-agent-launch'
import { defineMethod, type RpcContext } from '../../../core'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'

const BTW_TIMEOUT_MS = 60_000

export function clientAsksBtw(
  context: Pick<RpcContext, 'clientKind' | 'clientCapabilities'>
): boolean {
  return (
    context.clientKind === undefined ||
    context.clientCapabilities?.includes(AGENT_SESSION_BTW_CLIENT_CAPABILITY) === true
  )
}

function createBtwAbortSignal(upstream?: AbortSignal): {
  signal: AbortSignal
  dispose: () => void
} {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('Timed out')), BTW_TIMEOUT_MS)
  const onAbort = () => controller.abort(upstream?.reason)
  if (upstream) {
    if (upstream.aborted) {
      controller.abort(upstream.reason)
    } else {
      upstream.addEventListener('abort', onAbort, { once: true })
    }
  }
  return {
    signal: controller.signal,
    dispose: () => {
      clearTimeout(timer)
      upstream?.removeEventListener('abort', onAbort)
    }
  }
}

async function readAntigravityBtwTail(input: {
  sessionId: string
  dataDir: string
  geminiDir: string
  providerConversationId?: string
  signal?: AbortSignal
}): Promise<string | null> {
  if (input.signal?.aborted || !input.providerConversationId) {
    return null
  }
  try {
    const { slotDir } = resolveAntigravitySessionSlot(
      input.dataDir,
      input.sessionId,
      input.geminiDir
    )
    const transcriptPath = join(
      slotDir,
      'brain',
      input.providerConversationId,
      '.system_generated',
      'logs',
      'transcript.jsonl'
    )
    const stat = await fs.stat(transcriptPath)
    if (input.signal?.aborted || !stat.isFile() || stat.size === 0) {
      return null
    }
    const readBytes = Math.min(stat.size, 8192)
    const handle = await fs.open(transcriptPath, 'r')
    try {
      const buffer = Buffer.alloc(readBytes)
      await handle.read(buffer, 0, readBytes, stat.size - readBytes)
      const tail = buffer.toString('utf8')
      return tail.length <= 1500 ? tail : `...(truncated)\n${tail.slice(-1500)}`
    } finally {
      await handle.close()
    }
  } catch {
    return null
  }
}

export const STRUCTURED_AGENT_SESSION_ASK_BTW_METHODS = [
  defineMethod({
    name: 'agentSession.askBtw',
    permission: 'workspace',
    share: SHARE_BY_SESSION,
    params: AskBtwParams,
    handler: async (params, ctx): Promise<AskBtwResult> => {
      if (!clientAsksBtw(ctx)) {
        throw agentSessionRefusalError('structured_agent_session_unsupported', {
          reason: 'clientCapabilityMissing'
        })
      }
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      const record = host.deps.store.getRecord(params.sessionId)
      if (!record) {
        throw new Error(`Structured session not found: ${params.sessionId}`)
      }
      const model = record.options?.model
      const providerConversationId = record.providerHandleChain.at(-1)?.handle.nativeId

      const { signal, dispose } = createBtwAbortSignal(ctx.signal)
      try {
        const history = await host.history({
          sessionId: params.sessionId,
          direction: 'tail',
          limit: 40
        })
        const liveItems =
          host
            .collaboratorsForTests()
            .runtimeState.currentEventSink(params.sessionId)
            ?.liveText() ?? []
        const userDataPath = process.env.ORCA_USER_DATA_PATH?.trim()
        const adapterTail =
          record.provider === 'antigravity' && providerConversationId && userDataPath
            ? await readAntigravityBtwTail({
                sessionId: params.sessionId,
                dataDir: userDataPath,
                geminiDir: process.env.GEMINI_CLI_HOME || join(homedir(), '.gemini'),
                providerConversationId,
                signal
              })
            : null

        const snapshot = buildAgentSessionBtwSnapshot({
          sessionId: params.sessionId,
          record: {
            provider: record.provider,
            ...(model ? { model } : {}),
            ...(record.conversationName ? { title: record.conversationName } : {})
          },
          journalItems: history.page.items,
          liveItems,
          agentRunning: host.agentRunning(params.sessionId),
          adapterTail
        })
        const prompt = buildBtwQuestionPrompt(snapshot, params.question)

        if (signal.aborted) {
          throw new Error('Request aborted')
        }

        if (
          (record.provider === 'grok' || record.provider === 'antigravity') &&
          host.deps.adapter.generateText
        ) {
          const raw = await host.deps.adapter.generateText({
            agent: record.provider,
            accountHome: record.accountHome,
            prompt,
            shouldExecute: () => !signal.aborted
          })
          const answer = raw ? cleanAgentAnswer(raw, 'btw-question') : ''
          if (!answer) {
            throw new Error('The assistant returned an empty answer.')
          }
          return {
            answer,
            ...(model ? { model } : {}),
            inFlightTools: snapshot.inFlightTools.length
          }
        }

        const settings = ctx.runtime.requireStore().getSettings()
        const source = normalizeSourceControlAiSettings(
          settings.sourceControlAi,
          settings.commitMessageAi
        )
        const baseRecipe = resolveSourceControlActionRecipe({
          settings,
          actionId: 'conversationName'
        })
        const resolved = resolveCommitMessageSettings(
          {
            ...settings,
            sourceControlAi: {
              ...source,
              actions: {
                ...source.actions,
                conversationName: normalizeSourceControlActionRecipe({
                  ...baseRecipe,
                  agentId: record.provider,
                  ...(model ? { model } : {})
                })
              }
            }
          },
          LOCAL_COMMIT_MESSAGE_HOST_KEY,
          'conversationName',
          null
        )
        if (!resolved.ok) {
          throw new Error(resolved.error)
        }
        const target = await ctx.runtime.resolveRuntimeFileTarget(
          `id:${record.location.workspaceId}`
        )
        const launchTarget = await chatNamingAgentTarget(
          record,
          target.worktree.path,
          (agent) => resolveHostStructuredAgentLaunchEnvironment(agent, settings),
          settings
        )
        const result = await runGenerationRequest({
          params: resolved.params,
          prompt,
          target: launchTarget,
          operation: 'btw-question',
          spawnAgent: spawnSourceControlAgent,
          shouldExecute: () => !signal.aborted
        })
        if (!result.success) {
          throw new Error(result.error)
        }
        const answer = cleanAgentAnswer(result.rawOutput, 'btw-question')
        if (!answer) {
          throw new Error('The assistant returned an empty answer.')
        }
        return {
          answer,
          ...(model ? { model } : {}),
          inFlightTools: snapshot.inFlightTools.length
        }
      } finally {
        dispose()
      }
    }
  })
]
