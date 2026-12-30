import { McpServersLine } from '../../../native-chat/agent-session-wire/providers/mcp-servers-line'
import { observeClaudeInitMcpServers } from './claude-init-mcp-servers'
import * as correctionRows from '../../subagents/claude-provisional-row-corrections'
import { adoptKeptClaudeWork } from '../../relay/claude-kept-turn'
import { ClaudeTaskInvocations } from '../../background-tasks/claude-task-invocations'
import { ClaudeCommandOutputTails } from './claude-command-output-tails'
import { ClaudeJournalBoundDelivery } from './claude-journal-bound-delivery'
import type * as contract from './claude-journal-translator-contract'
import * as items from './claude-structured-item-translation'
import { createClaudeTurnActivityPublisher } from '../turns/claude-turn-activity'
import {
  claudeProviderFrameKind,
  createClaudeProviderFrameFallback,
  isClaudeProgressFrame
} from '../launch/claude-structured-provider-fallback'
import { ClaudeBackgroundTaskRows } from '../../background-tasks/claude-background-task-rows'
import { ClaudeToolOriginRegistry } from '../../subagents/claude-tool-origin-registry'
import { createClaudeStreamedThinking } from './claude-streamed-thinking'
import { ClaudeSubagentIdentities } from '../../subagents/claude-subagent-identities'
import { ClaudeJournaledSubagents } from '../../subagents/claude-subagent-journaled-identities'
import type { ClaudeStopCheck } from '../../claude-stop-readings'
import { createClaudeStreamedBlockRegistry } from './claude-streamed-block-identity'
import * as checkpoints from './claude-streamed-text-checkpoints'
import { claudeFrameParentRef } from '../turns/claude-turn-opening'
import { ClaudeUnansweredResults } from '../turns/claude-unanswered-results'
import { ClaudeOpenTurn, withClaudePromptSuggestions } from '../turns/claude-open-turn'
import {
  absorbClaudeCommandFrame,
  claudeCommandCurrentTurn,
  claudeDropsHeldCommand,
  releaseClaudeCommandEvidence
} from '../turns/claude-command-turn'
import { ClaudeContextFacts } from '../../context-usage/claude-context-facts'
import { ClaudePromptCacheClock } from '../../context-usage/claude-prompt-cache-clock'
import { claudeSessionStateEndsTurn } from '../turns/claude-session-state-turn-over'
import { ClaudeJournalPrompts } from './claude-structured-journal-prompts'
import { claudeChildToolQueries } from '../../subagents/claude-child-tool-queries'
import * as messages from './claude-message-journaling'
import * as claudeResults from './claude-result-journaling'
import { endClaudeStreams } from './claude-open-stream-endings'
import { ClaudeAssistantFailures } from './claude-assistant-failures'
import { ClaudeUsageLimits } from './claude-usage-limits'
import { ClaudeThreadGoal } from './claude-thread-goal'
import { createClaudeFinalOutputCoverage } from './claude-final-output-coverage'
import { withClaudeConversationContent } from './claude-internal-message-content'
import { observeClaudeRootCycleFrame } from './claude-root-cycle-observation'
import * as pluginInput from './claude-plugin-input-failure-journal'

export function createClaudeJournalTranslator(
  deps: contract.ClaudeJournalTranslatorDeps
): contract.ClaudeJournalTranslator {
  const coverage = createClaudeFinalOutputCoverage(deps.sink)
  deps = { ...deps, sink: coverage.sink }
  const delivery = deps.delivery ?? new ClaudeJournalBoundDelivery(deps.sink)
  const tools = new Map<string, items.ClaudeToolUse>()
  const turnScope = () => turn.turnScope
  const prompts = new ClaudeJournalPrompts({
    ...deps,
    turnScope,
    producerOf: (prompt) => childQueries.promptProducer(prompt)
  })
  const streamedBlocks = createClaudeStreamedBlockRegistry()
  const journaled = new ClaudeJournaledSubagents(() => deps.sink.journalSnapshot?.() ?? null)
  const toolOrigins = new ClaudeToolOriginRegistry(journaled.launchOrigin)
  const usageLimits = new ClaudeUsageLimits()
  const turn = new ClaudeOpenTurn({
    sink: deps.sink,
    // Keep existing stamps when superseding a turn ends pending attribution corrections.
    turnSuperseded: () => corrections.abandon(),
    endOpenWork: (...e) => endClaudeStreams(streamedThinking, streamedText, streamedBlocks, ...e),
    onOpen: (opened) => {
      usageLimits.adoptAttempt(opened, opened.userItemId)
      context.markActivity()
      taskAnswers.opened(opened)
    },
    takePendingContextUsage: (identity) => context.takePendingForTurn(identity),
    onContextUsagePersisted: () => context.clearLiveIfIdle()
  })
  const context = new ClaudeContextFacts(turn, deps.sink)
  const turnActivity = createClaudeTurnActivityPublisher(turn, deps.sink)
  const promptCache = new ClaudePromptCacheClock()
  const mcpLine = new McpServersLine(deps.sink, 'claude')
  const fallbackId = deps.fallbackIdPrefix ?? 'acquisition'
  const providerFallback = createClaudeProviderFrameFallback(deps.sink, fallbackId, turnScope)
  const isMonitorCall = (id: string) => toolOrigins.has(id) && tools.get(id)?.name === 'Monitor'
  const taskInvocations = new ClaudeTaskInvocations(journaled, isMonitorCall)
  const taskAnswers = new ClaudeUnansweredResults(turn, toolOrigins, taskInvocations)
  const subagents = new ClaudeSubagentIdentities({
    taskInvocations,
    isForwardedParentTool: (toolUseId) => toolOrigins.has(toolUseId),
    childOwnerRefOf: (toolUseId) => toolOrigins.childOwnerRef(toolUseId),
    journaled
  })
  const childQueries = claudeChildToolQueries({ tools, toolOrigins, linkage: subagents.linkage })
  const corrections = new correctionRows.ClaudeProvisionalRowCorrections({
    ...subagents.linkage,
    turnScope,
    rewrite: correctionRows.claudeProvisionalCorrectionWriter(deps.sink),
    publish: () => deps.sink.publish()
  })
  const backgroundTasks = new ClaudeBackgroundTaskRows({
    sink: deps.sink,
    isForwardedParentTool: (toolUseId) => toolOrigins.has(toolUseId),
    rosteredByEarlierRun: journaled.isSubagent,
    taskInvocations,
    openOutputTurn: taskAnswers.openOutputTurn,
    resolveTaskNotificationOrigin: toolOrigins.launchOf,
    turnScope,
    onPersistenceFailure: deps.onBackgroundTaskJournalFailure,
    handedOff: deps.handedOff
  })
  const streamedText = checkpoints.createClaudeStreamedTextCheckpoints({
    ...(deps.coalesceMs === undefined ? {} : { coalesceMs: deps.coalesceMs }),
    ...(deps.schedule ? { schedule: deps.schedule } : {}),
    producer: subagents.linkage,
    sink: deps.sink,
    liveBody: items.claudeStreamingMessageBody,
    persist: (identity, text, options, ended, onCommitted) => {
      const scoped = { ...options, turnScope: turnScope(), ...(ended ? { lifecycle: true } : {}) }
      deps.sink.appendItem(identity, items.claudeStreamingMessageBody(text), scoped, onCommitted)
      deps.sink.publish()
    }
  })
  const streamedThinking = createClaudeStreamedThinking({
    ...deps,
    producer: subagents.linkage,
    turnScope
  })
  const streams = [streamedText, streamedThinking]
  const flush = (): void => streams.forEach((stream) => stream.flush())
  const unbind = checkpoints.bindClaudeUnsavedText(deps.sink, streams)

  const commandOutput = new ClaudeCommandOutputTails({
    sink: deps.sink,
    tools,
    place: deps.commandOutputPlace ?? (() => null),
    stampFor: (toolUseId) => corrections.stampFor(toolOrigins.childOwnerRef(toolUseId))
  })

  const messageContext: messages.ClaudeMessageJournalContext = {
    commandOutput,
    sink: deps.sink,
    tools,
    streamedBlocks,
    streamedText,
    streamedThinking,
    subagents,
    toolOrigins,
    isMonitorCall,
    backgroundTasks,
    providerFallback,
    corrections,
    turn,
    assistantFailures: new ClaudeAssistantFailures(
      deps.account,
      deps.model,
      deps.externalAuth,
      () => ({ owner: deps.cliOwner?.() ?? 'unknown', version: context.cliVersion })
    ),
    usageLimits,
    threadGoal: new ClaudeThreadGoal(() => deps.sink.journalSnapshot?.()?.threadGoal),
    ...(deps.mcpApps ? { mcpApps: deps.mcpApps } : {})
  }
  const resultContext: claudeResults.ClaudeResultJournalContext = {
    ...messageContext,
    prompts,
    context,
    goalBackgroundWork: deps.goalBackgroundWork ?? (() => 'unverifiable'),
    acceptStartupFailure: deps.acceptStartupFailure,
    steerAwaitingEcho: deps.steerAwaitingEcho ?? (() => false)
  }

  const finish = (
    observedAt: number,
    failed: boolean,
    stopCheck: ClaudeStopCheck | null = null
  ): void => {
    prompts.retryPendingCancellations()
    flush()
    corrections.abandon()
    usageLimits.clearPending()
    commandOutput.stopAll()
    backgroundTasks.settleSession()
    turnActivity.reset()
    pluginInput.settleClaudeInterruptedTurn(turn, observedAt, failed, stopCheck)
  }
  const handle = withClaudeConversationContent((event) => {
    if (event.type === 'retiring') {
      return pluginInput.journalClaudePluginInputFailure({ event, turn, sink: deps.sink, finish })
    }
    if (event.type === 'ended') {
      return finish(event.observedAt ?? Date.now(), event.failure?.kind === 'pluginInputRequired')
    }
    turn.observeStartedSend(event.type === 'message' ? (event.startedSend ?? null) : null)
    const at = (event.type === 'message' ? event.observedAt : undefined) ?? Date.now()
    if (event.type === 'message') {
      taskAnswers.observe(event.message, at)
      observeClaudeRootCycleFrame(event, { context, turn, deps, turnScope })
      promptCache.observe(event)
      usageLimits.observe(event.message, at, turn.usageLimitAttempt, event.startedSend)
      if (absorbClaudeCommandFrame(messageContext, event.message, at)) {
        return
      }
      if (messages.journalClaudeStream(messageContext, event.message, at)) {
        return turnActivity.publish(event)
      }
    }
    // Observe announcements before flushing so buffered rows receive their resolved producer stamp.
    const announced = event.type === 'message' && subagents.observeFrame(event.message)
    // Only ahead of a frame that can write a row: one per thinking token rewrote the whole row.
    if (!(event.type === 'message' && isClaudeProgressFrame(event.message))) {
      flush()
    }
    if (announced) {
      corrections.retry()
      streamedText.reattribute()
      streamedThinking.reattribute()
    }
    if (event.type === 'prompt') {
      prompts.handle(event)
    } else if (event.type === 'prompt-cancelled') {
      prompts.retryPendingCancellations()
      prompts.cancel(event.promptKey, event.agentEnded)
    } else if (event.type === 'message' && event.message.type === 'result') {
      claudeResults.journalClaudeResult(resultContext, event.message, at, event.commandAnswer)
    } else if (event.type === 'message') {
      observeClaudeInitMcpServers(mcpLine, event.message)
      backgroundTasks.observe(event.message, at)
      commandOutput.observe(event.message)
      messageContext.assistantFailures.observe(event.message)
      messageContext.assistantFailures.authRetry(event.message, turn.command ? null : turn.id)
      if (
        !prompts.completeElicitation(event.message, at) &&
        !messages.journalClaudeMessage(
          messageContext,
          event.message,
          event.startsTurn === true,
          at,
          event.requestedAt,
          event.clientMessageId
        )
      ) {
        providerFallback.append(
          claudeProviderFrameKind(event.message),
          event.message,
          undefined,
          undefined,
          event.startedSend ? { liveRetryShown: true } : undefined,
          corrections.stampFor(claudeFrameParentRef(event.message))
        )
      }
      if (turn.isOpen) {
        mcpLine.flush(turnScope(), true)
      }
      context.observeResponse(event.message, at)
      turnActivity.publish(event)
      // Idle also closes faults without a result; the live cause decides failed reopening.
      const { command } = turn
      const dropped = claudeDropsHeldCommand(command, event.message)
      if (dropped || claudeSessionStateEndsTurn(event.message)) {
        corrections.abandon()
        turnActivity.reset()
        const waits = event.commandAnswer === 'waits'
        if (waits || dropped) {
          releaseClaudeCommandEvidence(deps.sink, turn, usageLimits)
        }
        if (command && waits) {
          command.heldAtIdle = true
        } else {
          claudeResults.settleClaudeIdle(messageContext, at)
        }
      }
    } else if (event.type === 'provider-frame') {
      providerFallback.append(event.kind, event.payload)
      turnActivity.publish(event)
    }
  })
  const handleTurnFrames = withClaudePromptSuggestions(turn, deps.sink, handle)
  return {
    handle: (event) => delivery.interpret(event, handleTurnFrames),
    journalPrompts: prompts,
    get currentTurnId() {
      return turn.id
    },
    currentTurnScope: turnScope,
    get commandTurnId() {
      return turn.command ? turn.id : null
    },
    beginCommand: (start) => turn.beginCommand(claudeCommandCurrentTurn(start)),
    forgetCommand: (turnId) => turn.forgetCommand(turnId),
    commandInterruptRequested: (turnId) => turn.commandInterruptRequested(turnId),
    turnCycle: turn,
    get openTurnHasInputWork() {
      return turn.isOpen && turn.inputChoiceWorkObserved
    },
    flush,
    mcpServers: (servers) => {
      mcpLine.report(servers)
      mcpLine.flush(turnScope(), turn.isOpen)
    },
    taskInvocations,
    taskAnswers,
    childTaskParent: subagents.parentOf,
    childToolOwner: childQueries.childToolOwner,
    childActivity: childQueries.childActivity,
    retryPendingTaskRows: () => backgroundTasks.retryPendingWrites(),
    retryPendingCancellations: () => prompts.retryPendingCancellations(),
    get pendingStreamedBlocks() {
      return streamedText.pending + streamedThinking.pending
    },
    get contextActivity() {
      return context.activityRevision
    },
    get cliVersion() {
      return context.cliVersion
    },
    usesExternalAuth: () => messageContext.assistantFailures.usesExternalAuth,
    promptCache,
    get finalOutputAdmitted() {
      return coverage.admitted
    },
    markContextActivity: () => context.markActivity(),
    subscribeContextActivity: (listener) => context.subscribeActivity(listener),
    subscribeContextUsageRequests: (listener) => context.subscribeReportRequests(listener),
    recordContextReport: (target, report, askedAt) => context.recordReport(target, report, askedAt),
    modelMayHaveChanged: () => context.modelMayHaveChanged(),
    modelWritten: (model) => context.modelWritten(model),
    adoptKept: (kept) => {
      promptCache.replayingKeptAgent()
      adoptKeptClaudeWork(turn, tools, kept, backgroundTasks, subagents, toolOrigins)
    },
    dispose: () => {
      commandOutput.stopAll()
      delivery.dispose()
      flush()
      context.dispose()
      streamedText.dispose()
      streamedThinking.dispose()
      unbind()
      tools.clear()
      prompts.clear()
      streamedBlocks.clear()
      corrections.abandon()
      subagents.dispose()
      backgroundTasks.dispose()
      taskInvocations.clear()
      toolOrigins.clear()
    }
  }
}
