// A bot automation run's result: when its turn ends, its last message goes to the bot's Chat, a channel, a Linear issue, or nowhere.
import type { AgentMessageSource } from '../../../shared/agent-session/journal/agent-session-message-source'
import type {
  Automation,
  AutomationBotTarget
} from '../../../shared/automations/automation-definition'
import type {
  AutomationPrecheckResult,
  AutomationRun
} from '../../../shared/automations/history/automation-run'
import type { Bot } from '../../../shared/bot-types'
import { errorMessage } from '#shared/errors/error-message'
import type {
  ConnectorBotPostAnswer,
  ConnectorTurnFor
} from '../../../shared/connectors/connector-cloud-contract'
import { botTurnFor } from '../turns/bot-turn-for'
import type { ConnectorResult } from '../../connector-cloud/connector-cloud-request'
import type { ConnectorBotPostBody } from '../../connector-cloud/connector-replies'
import type { ConversationKey } from '../../external-conversations/external-conversation-types'
import type { AutomationLaunch } from '../../automations/launch/automation-launch'
import type { BotRunResults } from '../../automations/bot-automation-launch'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  alertBotCouldNotStart,
  BOT_COULD_NOT_FINISH_COPY,
  notifyBotCouldNotFinish,
  runtimeBotOwnerNotice,
  type BotOwnerNoticeDeps
} from '../automations/bot-could-not-finish'
import { chatTookRunResult } from './bot-automation-sessions'
import { botSessionAgent } from '../turns/bot-preamble'
import { requireStructuredHost, runtimeBotChats } from '../chats/bot-chat-session'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { runtimeBotRunNotStarted, showBotRunNotStarted } from './bot-run-not-started'
import { isQuietBotResult, quietBotResultText } from '../../../shared/bot-quiet-result'
import { structuredAgentSessionRefusalLine } from '../../../shared/agent-session/requests/structured-agent-session-turn-failure'
import { tuiAgentDisplayName } from '../../../shared/agent-launch/catalog/tui-agent-display-names'
import * as resultNote from './bot-run-result-note'
import { BOT_RUN_RESULT_COPY as COPY } from './bot-run-result-note'
import type { BotHomeOf } from '../../../shared/bots/chats/bot-home-of'
import { automationHome, recordedAutomationHome } from '../access/bot-conversation-acts-for'
import { writeStructuredAgentSessionOrcaNote } from '../../native-chat/agent-session-wire/structured-agent-session-orca-note'
import { botTurnFailureFields } from '../turns/bot-turn-failure-fields'
import {
  automationRunFailure,
  automationRunProviderDetail
} from '../../../shared/automations/history/automation-run-failure-copy'
import { postBotRunResult } from './bot-run-result-post'
import { watchBotTurnEnds, type BotTurnEnd } from './bot-run-turn-watch'
import {
  postToOwner,
  type PostToOwnerInput,
  type PostToOwnerResult
} from '../../local-connectors/post-to-owner'
import { orcaSignInServer } from '../hosts/orca-sign-in-server'
import {
  orcaCloudNeedsSignIn,
  type OrcaSignInServer
} from '../../../shared/bots/hosts/host-orca-sign-in'
import { runAutomationArtifactCheck } from '../../automations/dispatch/automation-artifact-check'
import { resolveBotAutomationRunTarget } from '../../automations/bot-run-target'

export type BotRunCompletion = Awaited<NonNullable<AutomationLaunch['completion']>>

export type BotRunDeliveryDependencies = BotOwnerNoticeDeps &
  resultNote.BotRunNoteDependencies & {
    sendToChat(
      bot: Bot,
      home: BotHomeOf,
      text: string,
      from: AgentMessageSource,
      messageId: string
    ): Promise<unknown>
    /** Null when Orca Cloud is not connected. */
    postAsBot(
      bot: Bot,
      body: ConnectorBotPostBody
    ): Promise<ConnectorResult<ConnectorBotPostAnswer>> | null
    /** This host is signed out of Orca, so nothing posts through Orca Cloud. */
    cloudSignedOut(): boolean
    /** This host's name when it is a headless server, whose signed-out note says how it signs in. */
    signInServer?(): OrcaSignInServer
    /** An Orca note in the run's own conversation, where its result shows. */
    noteToRun(sessionId: string, noteId: string, text: string): Promise<unknown>
    /** The bot's words in an event's thread through the run's own cloud conversation, linking no
     *  chat; null when Orca Cloud is not connected. */
    replyInThread(
      conversation: ConversationKey,
      replyId: string,
      text: string,
      turnFor: ConnectorTurnFor
    ): Promise<ConnectorResult<{ notices?: string[] }>> | null
    /** Whom the run's conversation acts for, so its Slack post counts as them (bot-turn-for.ts). */
    turnForOf(sessionId: string): Promise<ConnectorTurnFor>
    /** Posts directly to the bot's paired desktop owner DM through the shared reply outbox. */
    postToOwner?(input: PostToOwnerInput): Promise<PostToOwnerResult>
    /** Live provider of the run's session; absent falls back to `bot.agent`. */
    sessionProvider?: (sessionId: string) => string | undefined
    /** The automation's opt-in artifact check, run after the turn's output is captured and
     *  before anything posts; null when the automation configured none. */
    runArtifactCheck?: (
      automationId: string,
      runId: string
    ) => Promise<AutomationPrecheckResult | null>
  }

export type BotRunResult = {
  automation: Pick<Automation, 'id' | 'name' | 'dtstart' | 'bot'>
  run: Pick<AutomationRun, 'id' | 'trigger' | 'createdAt'>
  bot: Bot
  target: Pick<AutomationBotTarget, 'runsIn' | 'resultsTo' | 'letBotReact'> & {
    /** A run that answers in its event's thread without taking it: its result is posted there. */
    threadPost?: ConversationKey
  }
  /** The conversation the run went to. */
  sessionId: string
  ended: BotTurnEnd
}

/** What a redelivery needs from the recorded run: where the result goes and what it said. */
export type BotRunRedelivery = {
  automation: Pick<Automation, 'id' | 'name' | 'dtstart' | 'bot'>
  run: Pick<AutomationRun, 'id' | 'trigger' | 'createdAt' | 'outputSnapshot' | 'delivery'>
  bot: Bot
  /** The conversation the run went to, when the delivery record kept it. */
  sessionId?: string
}

/** Delivers a finished run's result and says how the run ended. */
export async function deliverBotRunResult(
  deps: BotRunDeliveryDependencies,
  result: BotRunResult
): Promise<BotRunCompletion> {
  const { automation, bot, ended } = result
  // result_unavailable: never another turn's answer in its place.
  if ('unavailable' in ended && ended.unavailable === 'shared') {
    // Its prompt was handled in that turn; only its own result post is skipped.
    return { status: 'completed', outputSnapshot: null, error: COPY.unavailable.shared }
  }
  if ('unavailable' in ended) {
    return { status: 'dispatch_failed', error: COPY.unavailable[ended.unavailable] }
  }
  if (ended.outcome !== 'success') {
    notifyBotCouldNotFinish(
      deps,
      bot,
      automation,
      {
        title: BOT_COULD_NOT_FINISH_COPY.title(bot.name),
        body: BOT_COULD_NOT_FINISH_COPY.turnEnded(automation.name),
        phone: false
      },
      result.sessionId
    )
    const agent = botSessionAgent(bot.agent, deps.sessionProvider?.(result.sessionId))
    const { error = COPY.failed(ended.outcome), ...failed } = botTurnFailureFields(ended, agent)
    await resultNote.leave(deps, result, 'couldNotFinish', ended.message.trim() || error)
    const why =
      ended.error ??
      structuredAgentSessionRefusalLine(ended.refusal, tuiAgentDisplayName(agent) ?? undefined)
    return {
      status: 'dispatch_failed',
      ...failed,
      error: why ?? error,
      ...automationRunProviderDetail(ended.providerDetail, [why ?? error])
    }
  }
  const raw = ended.message.trim()
  const quiet = isQuietBotResult(raw)
  const message = quiet ? '' : quietBotResultText(raw)
  const outputSnapshot = message
    ? { format: 'plain_text' as const, content: message, capturedAt: Date.now(), truncated: false }
    : null
  // The artifact check gates delivery: a failed check keeps the snapshot on the run and posts nothing.
  const artifactCheck = deps.runArtifactCheck
    ? await deps
        .runArtifactCheck(automation.id, result.run.id)
        .catch((error: unknown): AutomationPrecheckResult => ({
          command: 'artifactCheck',
          exitCode: null,
          timedOut: false,
          durationMs: 0,
          stdout: '',
          stderr: '',
          stdoutTruncated: false,
          stderrTruncated: false,
          error: errorMessage(error),
          startedAt: Date.now(),
          completedAt: Date.now()
        }))
    : undefined
  return postBotRunResult(
    deps,
    result,
    message,
    outputSnapshot,
    {
      backgroundTimedOut: ended.backgroundTimedOut === true,
      quiet
    },
    { artifactCheck: artifactCheck ?? undefined }
  )
}

/** The posting dependencies a run result needs, shared by live delivery and redelivery. */
export function runtimeBotRunDeliveryDeps(runtime: OrcaRuntimeService): BotRunDeliveryDependencies {
  const chats = runtimeBotChats(runtime)
  return {
    sendToChat: (bot, home, text, from, messageId) =>
      chatTookRunResult(chats.sendToChat(bot.id, home, text, from, { messageId }), messageId),
    noteToChat: resultNote.runtimeNoteToChat(runtime, chats),
    homeOf: (bot, target) => automationHome(runtime, bot, target),
    postAsBot: (bot, body) => runtime.getConnectorCloud()?.postAsBot(bot.id, body) ?? null,
    cloudSignedOut: () => orcaCloudNeedsSignIn(runtime.getConnectorCloud()?.status()),
    signInServer: () => orcaSignInServer(runtime),
    noteToRun: async (sessionId, noteId, text) =>
      writeStructuredAgentSessionOrcaNote(await requireStructuredHost(runtime), sessionId, noteId, {
        kind: 'status',
        text
      }),
    replyInThread: resultNote.runtimeReplyInThread(runtime),
    postToOwner: (input) => postToOwner(runtime, input),
    // The host delivers the run's own result: no request to verify.
    turnForOf: (sessionId) => botTurnFor(runtime, sessionId, 'host'),
    runArtifactCheck: (automationId, runId) => {
      const store = typeof runtime.requireStore === 'function' ? runtime.requireStore() : null
      if (!store?.listAutomations || !store.listAutomationRuns) {
        return Promise.resolve(null)
      }
      const listAutomations = store.listAutomations.bind(store)
      const listAutomationRuns = store.listAutomationRuns.bind(store)
      return runAutomationArtifactCheck(
        { listAutomations, listAutomationRuns },
        automationId,
        runId,
        (entry) =>
          entry.bot
            ? resolveBotAutomationRunTarget(
                {
                  getSettings: () => store.getSettings(),
                  getBots: store.getBots?.bind(store),
                  getFolderWorkspaces: () => store.getFolderWorkspaces?.() ?? []
                },
                entry.bot
              )
            : { ok: false, ...automationRunFailure('noDispatchHost') },
        (bot, target) => recordedAutomationHome(runtime, bot, target)
      )
    },
    sessionProvider: (id) =>
      getStructuredAgentSessionHost()?.deps.store.getConversation(id)?.provider,
    ...runtimeBotOwnerNotice(runtime)
  }
}

export function runtimeBotRunResults(runtime: OrcaRuntimeService): BotRunResults {
  const chats = runtimeBotChats(runtime)
  return {
    watch: async () =>
      watchBotTurnEnds(await requireStructuredHost(runtime), { waitForBackgroundWork: true }),
    couldNotStart: (bot, automation, notStarted) => {
      alertBotCouldNotStart(runtimeBotOwnerNotice(runtime), bot, automation)
      if (notStarted) {
        void showBotRunNotStarted(
          runtimeBotRunNotStarted(runtime, chats),
          bot,
          automationHome(runtime, bot, automation.bot),
          notStarted.destination,
          notStarted.card
        )
      }
    },
    deliver: (result) => deliverBotRunResult(runtimeBotRunDeliveryDeps(runtime), result)
  }
}
