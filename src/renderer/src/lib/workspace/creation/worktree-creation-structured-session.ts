import { botMentionsAt } from '#shared/bots/turns/bot-mention-context'
import { isPendingCreationInFront } from '@/lib/workspace/creation/worktree-creation-surface'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import type { ActivateAndRevealResult } from '@/lib/workspace/activation/worktree-activation-outcome'
import { adoptAgentSessionLaunchVerdict } from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import type { AgentLaunchRoute } from '@/lib/agent-session/launch/routing/agent-launch-routing'
import type { WorktreeCreationRequest } from '@/lib/workspace/creation/pending-worktree-creation'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { projectPendingStructuredWorktreeRequest } from '@/lib/workspace/creation/pending-worktree-structured-request'
import { beginStructuredAgentSessionProvisionalLaunch } from '@/lib/agent-session/structured-agent-session-provisional-tab'
import { handOffWorktreeCreationChatDraft } from '@/store/native-chat/drafts/worktree-creation-chat-draft-handoff'
import {
  applyCrossWindowWorktreeChatHandoffInput,
  resolveStructuredSessionHandoffSource,
  type WorktreeCreationCrossWindowHandoff
} from '@/lib/workspace/creation/worktree-creation-cross-window-input-sync'
import {
  openBackgroundDeclinedTerminal,
  openLayoutRefusedWorktreeTerminalFallback
} from '@/lib/workspace/creation/worktree-creation-background-mount'
import {
  holdNativeChatStagedInput,
  captureNativeChatStagedInput,
  detachNativeChatStagedFiles,
  hasNativeChatStagedFiles
} from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import { placeCreatedChatBeforeSetup } from '@/lib/workspace/creation/worktree-creation-chat-tab-placement'
import {
  batchPendingChatMessages,
  capturePendingCreationQueuedChatMessages
} from '@/lib/workspace/creation/worktree-creation-queued-chat-messages'
import { nativeChatComposerHasUserContent } from '@/store/native-chat/attachments/native-chat-pending-attachment-cache'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'

export type WorktreeCreationStructuredSessionResult = {
  accepted: boolean
  cancelled: boolean
  /** A confirmed launch settlement started a chat session or a terminal. */
  started: boolean
  /** The agent the launch froze, after any pending-chat harness switch. */
  agent: string | null
  retainedInput?: true
  activation: ActivateAndRevealResult | false
  primaryTabId: string | null
}

type LaunchStructuredWorktreeSessionArgs = {
  creationId: string
  request: WorktreeCreationRequest
  /** Required: a non-structured route opens no session here, so the caller must have gated on it. */
  agentLaunchRoute: AgentLaunchRoute
  worktreeId: string
  shouldActivateOnCompletion: boolean
  activation: ActivateAndRevealResult | false
  primaryTabId: string | null
  /** The Setup tab this create opened. */
  setupTabId?: string
  crossWindowHandoff?: WorktreeCreationCrossWindowHandoff
}

export async function launchStructuredWorktreeSession(
  args: LaunchStructuredWorktreeSessionArgs
): Promise<WorktreeCreationStructuredSessionResult> {
  let { activation, primaryTabId } = args
  const settled = { accepted: true, cancelled: false, started: false, agent: null as string | null }
  const handoff = args.crossWindowHandoff
  if (!args.request.agent || args.agentLaunchRoute !== 'structured-native-chat') {
    return { ...settled, activation, primaryTabId }
  }
  const isCancelled = (): boolean =>
    !handoff && !useAppStore.getState().pendingWorktreeCreations[args.creationId]
  if (isCancelled()) {
    return { ...settled, cancelled: true, activation, primaryTabId }
  }
  if (!handoff) {
    // Freeze the first send; unsent typing stays with the composer until its replacement is ready.
    useAppStore.getState().updatePendingWorktreeCreation(args.creationId, {
      worktreeId: args.worktreeId,
      chatInputHandedOff: true,
      chatHandedOffAt: Date.now()
    })
  }
  const frozen = handoff
    ? undefined
    : useAppStore.getState().pendingWorktreeCreations[args.creationId]
  const pending = batchPendingChatMessages(frozen)
  const request = handoff
    ? args.request
    : projectPendingStructuredWorktreeRequest(pending, args.request)
  const { agent } = request
  if (!agent) {
    return { ...settled, activation, primaryTabId }
  }
  settled.agent = agent
  const promptSkills = handoff?.heldChatSkills ?? pending?.heldChatSkills
  const { sourceScope, queuedSource } = resolveStructuredSessionHandoffSource(
    args.creationId,
    agent,
    handoff,
    pending
  )
  const queued = capturePendingCreationQueuedChatMessages(sourceScope, queuedSource)
  const promptAttachments = queued.heldAttachments
  const promptInput = {
    text: request.launchDraftPrompt ?? request.quickPrompt,
    attachments: promptAttachments
  }
  if (pending !== frozen) {
    // Replace the individual file holds so settling the batch releases them all.
    holdNativeChatStagedInput(sourceScope, promptInput)
  }
  const prepareInput = captureNativeChatStagedInput(sourceScope, promptInput)
  const pairedServerId = runtimeEnvironmentIdOrLocalUnlessTwin(
    useAppStore.getState(),
    args.worktreeId
  )
  // A paired server's text keeps its quotes until upload, so a returned message still names its files.
  const agentText = (text: string): string =>
    pairedServerId ? text : prepareInput.localInput({ text }).text
  const launchInput = { ...promptInput, text: agentText(promptInput.text) }
  const needsChat = (): boolean =>
    Boolean(
      botMentionsAt(launchInput.text).length > 0 ||
      handoff?.hasPendingChatInput ||
      promptAttachments?.length ||
      promptSkills?.length ||
      frozen?.queuedChatMessages?.length ||
      (!handoff && nativeChatComposerHasUserContent(sourceScope)) ||
      hasNativeChatStagedFiles(sourceScope)
    )
  const retainInput = (): WorktreeCreationStructuredSessionResult => {
    if (handoff) {
      return { accepted: false, cancelled: false, started: false, agent, activation, primaryTabId }
    }
    useAppStore.getState().updatePendingWorktreeCreation(args.creationId, {
      worktreeId: args.worktreeId,
      status: 'error',
      error: translate(
        'components.native-chat.creationChatNotOpened',
        'Your worktree is ready, but the chat could not open. Retry to open it with your message.'
      )
    })
    return { ...settled, retainedInput: true, activation, primaryTabId }
  }
  // Reuse composer-fixed route/delivery through retries; later host changes must not re-resolve this create.
  const plan = adoptAgentSessionLaunchVerdict({
    route: args.agentLaunchRoute,
    requestedSurface: request.requestedSurface ?? (needsChat() ? 'chat' : undefined),
    requestId: args.creationId,
    agent,
    ...(request.launchInputs?.sessionOptions
      ? { launchOptions: request.launchInputs.sessionOptions }
      : {}),
    ...(request.launchInputs?.chatSessionOptions !== undefined
      ? { chatLaunchOptions: request.launchInputs.chatSessionOptions }
      : {}),
    prompt: launchInput.text,
    promptAttachments,
    promptSkills,
    ...(hasNativeChatStagedFiles(sourceScope)
      ? {
          preparePrompt: async (sessionId, target) =>
            prepareInput.prepare(
              {
                ...launchInput,
                skills: promptSkills
              },
              {
                sessionId,
                runtimeEnvironmentId: target.kind === 'environment' ? target.environmentId : null
              }
            )
        }
      : {}),
    ...(request.promptDelivery ? { promptDelivery: request.promptDelivery } : {})
  })
  let layoutRefused = false
  const abandoned = new AbortController()
  const revealAbandoned = new AbortController()
  const tabOpen = Promise.withResolvers<string | null>()
  const stopWaiting = (): void => tabOpen.resolve(null)
  abandoned.signal.addEventListener('abort', stopWaiting, { once: true })
  const unsubscribe = handoff
    ? () => {}
    : useAppStore.subscribe((state) => {
        if (state.activeView !== 'terminal' || !isPendingCreationInFront(state, args.creationId)) {
          revealAbandoned.abort()
        }
        if (!state.pendingWorktreeCreations[args.creationId]) {
          abandoned.abort()
          revealAbandoned.abort()
        }
      })
  const handOffDraft = (tabId: string | null): Promise<void> =>
    handoff
      ? Promise.resolve()
      : handOffWorktreeCreationChatDraft({
          creationId: args.creationId,
          worktreeId: args.worktreeId,
          sourceScope,
          tabId,
          shouldActivateOnCompletion: args.shouldActivateOnCompletion,
          abandonedSignal: abandoned.signal,
          revealAbandonedSignal: revealAbandoned.signal
        })
  // The surfaces that took the input: a published chat, or (plain text only) a terminal.
  let chatOpened = false
  let reached = false
  let started = false
  const inputLost = (): boolean =>
    (!chatOpened && needsChat()) || (!reached && Boolean(plan.prompt?.trim()))
  try {
    const launch = beginStructuredAgentSessionProvisionalLaunch({
      plan,
      hooks: { signal: abandoned.signal },
      declinedTerminal: { agentArgs: request.launchInputs?.agentArgs },
      target: { worktreeId: args.worktreeId },
      activate: handoff ? true : args.shouldActivateOnCompletion,
      ...(args.shouldActivateOnCompletion
        ? {}
        : {
            onHostDeclined: (host) =>
              openBackgroundDeclinedTerminal(
                { ...args, request: { ...request, quickPrompt: agentText(request.quickPrompt) } },
                host,
                pending?.heldChatMessage && agentText(pending.heldChatMessage),
                abandoned.signal
              )
          }),
      beforeOpen: () => !abandoned.signal.aborted && !isCancelled(),
      onTabOpenSettled: (tabId, reason) => {
        layoutRefused = reason === 'layout-refused'
        if (tabId && args.setupTabId) {
          placeCreatedChatBeforeSetup(args.worktreeId, tabId, args.setupTabId)
        }
        void handOffDraft(tabId).then(
          () => tabOpen.resolve(tabId),
          (error: unknown) => {
            console.error('worktree create: draft handoff failed', args.worktreeId, error)
            tabOpen.resolve(tabId)
          }
        )
      }
    })
    if (!launch && handoff) {
      return { accepted: false, cancelled: false, started: false, agent, activation, primaryTabId }
    }
    if (launch) {
      // Keep the pending chat until the layout owner's answering frame provides its replacement.
      primaryTabId = await tabOpen.promise
      if (primaryTabId !== null) {
        void launch.promptDeliveryResult?.then(() => prepareInput.release())
      }
      if (abandoned.signal.aborted || isCancelled()) {
        launch.cancel()
        queued.release()
        return { ...settled, cancelled: true, activation, primaryTabId }
      }
      chatOpened = primaryTabId !== null
      void queued.deliverToTab(primaryTabId, launch.promptDeliveryResult)
      applyCrossWindowWorktreeChatHandoffInput(
        primaryTabId,
        agent,
        handoff,
        launch.promptDeliveryResult
      )
      if (!layoutRefused) {
        const settlement = await launch.settlement
        // A published provisional tab is not a started agent; only the host's confirmed answer is.
        started = settlement.kind === 'structured' || settlement.kind === 'terminal'
        reached = chatOpened || (launch.tab === null && settlement.kind === 'terminal')
      } else {
        reached = chatOpened
      }
    }
    const stillVisible = (): boolean =>
      !activation &&
      useAppStore.getState().activeView === 'terminal' &&
      isPendingCreationInFront(useAppStore.getState(), args.creationId)
    if (
      launch &&
      args.shouldActivateOnCompletion &&
      !reached &&
      plan.prompt &&
      layoutRefused &&
      !needsChat() &&
      isTuiAgent(agent)
    ) {
      if (abandoned.signal.aborted || isCancelled()) {
        launch.cancel()
        return { ...settled, cancelled: true, activation, primaryTabId }
      }
      const fallback = await openLayoutRefusedWorktreeTerminalFallback({
        creationId: args.creationId,
        worktreeId: args.worktreeId,
        agent,
        request,
        prompt: plan.prompt,
        promptDelivery: plan.promptDelivery,
        activate: stillVisible()
      })
      if (fallback.reached) {
        started = true
        reached = true
        primaryTabId = fallback.primaryTabId
      }
    }
    if (inputLost() && !isCancelled()) {
      return retainInput()
    }
    if (launch && args.shouldActivateOnCompletion && stillVisible()) {
      activation = activateAndRevealWorktree(args.worktreeId, {
        providesInitialSurface: chatOpened || (reached && layoutRefused),
        worktreeCreationId: args.creationId
      })
      primaryTabId ??= activation === false ? null : activation.primaryTabId
    }
  } catch (error) {
    // Contain this fire-and-forget caller’s errors or the panel remains mid-create.
    console.error('worktree create: structured chat tab failed to open', args.worktreeId, error)
    if (inputLost() && !isCancelled()) {
      return retainInput()
    }
    return { ...settled, started, activation, primaryTabId }
  } finally {
    if (handoff && !chatOpened) {
      detachNativeChatStagedFiles(sourceScope)
      prepareInput.release()
      queued.release()
    }
    abandoned.signal.removeEventListener('abort', stopWaiting)
    unsubscribe()
  }
  return { ...settled, started, activation, primaryTabId }
}
