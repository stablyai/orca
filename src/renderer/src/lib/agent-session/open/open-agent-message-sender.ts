// Open the sender through chat or terminal-handle routes; choose feedback from the answering host’s evidence, never the sender’s address shape.

import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { isRuntimeCompatBlockError } from '@/runtime/rpc/compatibility/runtime-protocol-compat'
import { captureRuntimeTargetPairing } from '@/runtime/rpc/environment-revisions/runtime-target-pairing'
import { showAgentPaneUnavailable } from '@/lib/agent-status/presentation/stale-agent-row'
import { cancelPendingChatOpen, watchChatOpenIntent } from './chat-open-intent'
import { callStructuredSessionParty } from './structured-session-restore'
import { sessionOpenDeps } from '@/lib/agent-session/open/session-open-deps'
import {
  activateAiVaultStructuredSession,
  openDesktopStructuredSession
} from './activate-ai-vault-structured-session'
import { structuredSessionOpenFeedbackText } from './structured-session-open-feedback-text'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { showChatOpenUnavailable } from './chat-open-failure-toast'
import { pairedServerTerminalFeedback, terminalEnvironmentId } from './paired-server-open'
import type { StructuredSessionOpenFeedback } from './activate-ai-vault-structured-session'
import { useAppStore } from '@/store/index'
import {
  focusTerminal,
  openLocatedAgentMessageSender,
  showLookupFailure
} from './open-located-agent-message-sender'
import type { LookupFailure } from './open-located-agent-message-sender'
import {
  agentMessageSenderOpens,
  agentMessageSenderReplacedOnHandle,
  agentMessageSenderUnavailableText,
  resolveAgentMessageSenderTarget
} from '@/lib/agent-session/senders/native-chat-agent-message-sender-target'
import { getKnownExecutionHostIdForWorktree } from '../../workspace/ownership/worktree-runtime-owner'
import {
  executionHostIdForStructuredTarget,
  resolveStructuredAgentSessionOwner,
  structuredAgentSessionOwnerForTab,
  structuredAgentSessionTargetForHost
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import type { OrchestrationCrewRow } from '#shared/orchestration/orchestration-crew'
import type { AgentMessageSource } from '#shared/agent-session/journal/agent-session-message-source'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { unreachableOpenFailure } from '#shared/agent-session/view/structured-session-open-failure-detail'
import { agentMessageShownName } from '#shared/agent-session/view/messages/agent-message-presentation'

type Sender = AgentMessageSource['senders'][number]
const opensInFlight = new Map<string, Promise<void>>()

/** Route all sender lookups to the host of the chat displaying the message. */
export function openAgentMessageSender(
  source: AgentMessageSource,
  sender: Sender,
  chatWorktreeId: string,
  target?: RuntimeClientTarget,
  dispatchId?: string,
  name?: string | null
): Promise<void> {
  const state = useAppStore.getState()
  // Read at click time, so a stale render cannot open what the host has since rejected.
  const resolve = (snapshot: typeof state) =>
    resolveAgentMessageSenderTarget(snapshot, sender, chatWorktreeId, target, dispatchId)
  const resolved = resolve(state)
  // A blank snapshot name falls back to what the sender's address calls it.
  const label = name ?? agentMessageShownName(sender) ?? undefined
  const reopen = () =>
    openAgentMessageSender(source, sender, chatWorktreeId, target, dispatchId, name)
  if (resolved.kind === 'located') {
    cancelPendingChatOpen()
    return openLocatedAgentMessageSender(resolved.location, label, {
      current: () => resolve(useAppStore.getState()),
      reopen
    })
  }
  // Only a publishing host's answer can say nothing opens; an older host keeps its own lookup.
  if (
    resolved.kind !== 'none' &&
    resolved.kind !== 'legacy' &&
    !agentMessageSenderOpens(resolved, sender)
  ) {
    toast.info(agentMessageSenderUnavailableText(resolved, label))
    return Promise.resolve()
  }
  const host =
    target ??
    (getKnownExecutionHostIdForWorktree(state, chatWorktreeId)
      ? structuredAgentSessionTargetForHost(
          resolveStructuredAgentSessionOwner(state, chatWorktreeId)
        )
      : null)
  if (!host) {
    showLookupFailure('unreachable', label)
    return Promise.resolve()
  }
  const key = `${executionHostIdForStructuredTarget(host)}\0${chatWorktreeId}\0${sender.party.address}\0${dispatchId ?? ''}`
  const inFlight = opensInFlight.get(key)
  if (inFlight) {
    return inFlight
  }
  const opening = openSender(source, sender, host, label, reopen)
    .catch((error: unknown) => {
      // Every answer above shows its own words; one that threw showed none.
      console.warn('[agent-message-sender] opening the sender failed', error)
      showLookupFailure(isRuntimeCompatBlockError(error) ? 'update' : 'unreachable', label)
    })
    .finally(() => opensInFlight.delete(key))
  opensInFlight.set(key, opening)
  return opening
}

async function openSender(
  source: AgentMessageSource,
  sender: Sender,
  host: RuntimeClientTarget,
  name: string | undefined,
  retry: () => Promise<void>
): Promise<void> {
  const { party } = sender
  // Mail identifies senders beyond old terminal handles; tasks carry no mail and resolve coordinators by address.
  const mail = source.orchestration?.message === 'mail-notice' ? source.orchestration.messages : []
  const messageIds = mail
    .filter((message) => message.from === party.address)
    .map((message) => message.messageId)
  const state = useAppStore.getState()
  const root = party.orcaSessionId
  const known = root
    ? Object.entries(state.unifiedTabsByWorktree).flatMap(([worktreeId, tabs]) =>
        tabs.flatMap((tab) =>
          tab.contentType === 'agent-session' &&
          tab.entityId === root &&
          structuredAgentSessionOwnerForTab(state, tab) === executionHostIdForStructuredTarget(host)
            ? [{ sessionId: root, worktreeId, agent: tab.agentSessionAgent }]
            : []
        )
      )[0]
    : undefined
  const result = await openDesktopStructuredSession(
    {
      kind: 'sender',
      party,
      messageIds,
      displayName: name,
      ...(known ? { fallback: known } : {})
    },
    { target: host, retry }
  )
  if (result.kind === 'terminal') {
    const targetEnvId = terminalEnvironmentId(host, result)
    const terminalTarget: RuntimeClientTarget = targetEnvId
      ? { kind: 'environment', environmentId: targetEnvId }
      : { kind: 'local' }
    const hostId = executionHostIdForStructuredTarget(terminalTarget)
    const paired =
      result.environmentId && result.handle.startsWith('term_')
        ? captureRuntimeTargetPairing(terminalTarget)
        : undefined
    const intent = paired && watchChatOpenIntent()
    let handle = result.handle
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        if (agentMessageSenderReplacedOnHandle(useAppStore.getState(), sender, hostId, handle)) {
          toast.info(agentMessageSenderUnavailableText({ kind: 'replaced' }, name))
          return
        }
        let failure: LookupFailure | 'gone' | undefined
        const navigated = await focusTerminal(handle, targetEnvId, {
          sameHostOnly: Boolean(result.environmentId),
          gone: () => {
            failure = 'gone'
          },
          lookupFailure: (reason) => {
            failure = reason
          }
        })
        if (navigated || intent?.moved() || (!failure && !paired)) {
          return
        }
        if (failure && failure !== 'gone') {
          return showLookupFailure(failure, name)
        }
        if (!paired || failure !== 'gone' || attempt > 0) {
          return showAgentPaneUnavailable()
        }
        // Only the execution host can resume a released terminal by its handle.
        const { location } = await callStructuredSessionParty(
          paired.target,
          'orchestration.partyOpen',
          handle,
          []
        )
        if (intent?.moved()) {
          return
        }
        paired.assertCurrent()
        if (location?.kind !== 'terminal' || location.environmentId) {
          return showAgentPaneUnavailable()
        }
        handle = location.handle
      }
    } catch (error) {
      if (!intent?.moved()) {
        throw error
      }
    } finally {
      intent?.stop()
    }
  }
}

type TerminalFocusFeedback = Parameters<typeof focusTerminal>[2]

/** Opens an orchestration party by address on its host; a terminal worker Orca closed reopens there. */
export async function openOrchestrationDispatch(
  address: string,
  label: string,
  host: RuntimeClientTarget,
  feedback?: { open?: StructuredSessionOpenFeedback; terminal?: TerminalFocusFeedback },
  pairedServer?: string,
  signal?: AbortSignal
): Promise<boolean> {
  const terminal = feedback?.terminal ?? {
    lookupFailure: (failure: LookupFailure) => showLookupFailure(failure, label, feedback?.open)
  }
  try {
    const result = await openDesktopStructuredSession(
      {
        kind: 'sender',
        party: { address, terminalHandle: null, orcaSessionId: null },
        messageIds: [],
        displayName: label
      },
      {
        target: host,
        pairedServer,
        deps: sessionOpenDeps(signal),
        feedback: feedback?.open,
        retry: () => openOrchestrationDispatch(address, label, host, feedback, pairedServer)
      }
    )
    if (signal?.aborted) {
      return false
    }
    if (result.kind === 'terminal') {
      // An agent known to have ended says how it ended, wherever its exited terminal ran.
      const ended = feedback?.open?.ended
      const onServer = ended
        ? { ...terminal, gone: () => ended(label) }
        : pairedServerTerminalFeedback(terminal, host, result, label)
      return await focusTerminal(
        result.handle,
        terminalEnvironmentId(host, result),
        onServer,
        signal
      )
    }
    return result.kind === 'opened'
  } catch (error) {
    showLookupFailure(
      isRuntimeCompatBlockError(error) ? 'update' : 'unreachable',
      label,
      feedback?.open
    )
    return false
  }
}

/** Crew opens share the sender's host-aware navigation; mailbox identity is never a terminal handle.
 *  `ended`: what to say, for an agent the caller knows has ended, when its host has nothing to open. */
export async function openOrchestrationCrewAgent(
  row: OrchestrationCrewRow,
  host: RuntimeClientTarget,
  options?: { ended?: () => void }
): Promise<void> {
  const unavailable = (detail: string) =>
    toast.error(
      translate('components.orchestrationCrew.openFailed', '{{name}}: {{detail}}', {
        name: row.label,
        detail
      })
    )
  const terminalExited = () =>
    unavailable(
      translate('components.orchestrationCrew.terminalExited', 'This terminal has exited.')
    )
  const target = row.openTarget
  const ended = options?.ended ? { ended: options.ended } : {}
  // Lookups give the sender open's remedies, named for the row the user clicked.
  const feedback: StructuredSessionOpenFeedback =
    target?.kind === 'chat'
      ? {
          unavailable: (_agent, context) => showChatOpenUnavailable(context, row.label),
          gone: () => unavailable(structuredSessionOpenFeedbackText.gone()),
          hostCannotOpen: () => unavailable(structuredSessionOpenFeedbackText.hostCannotOpen()),
          notLocated: () => unavailable(structuredSessionOpenFeedbackText.notLocated()),
          ...ended
        }
      : {
          unavailable: (_agent, context) => showChatOpenUnavailable(context, row.label),
          hostCannotOpen: () => unavailable(structuredSessionOpenFeedbackText.hostCannotOpen()),
          gone: () => unavailable(structuredSessionOpenFeedbackText.gone()),
          notLocated: () => unavailable(structuredSessionOpenFeedbackText.notLocated()),
          terminalGone: terminalExited,
          ...ended
        }
  const environmentId = host.kind === 'environment' ? host.environmentId : null
  const terminalFeedback = {
    gone: options?.ended ?? terminalExited,
    lookupFailure: (failure: LookupFailure) => showLookupFailure(failure, row.label, feedback)
  }
  if (target?.kind === 'dispatch') {
    await openOrchestrationDispatch(target.address, row.label, host, {
      open: feedback,
      terminal: terminalFeedback
    })
    return
  }
  try {
    if (target?.kind === 'terminal') {
      await focusTerminal(target.handle, environmentId, terminalFeedback)
      return
    }
    if (target?.kind !== 'chat') {
      unavailable(
        row.hostLabel
          ? translate('components.orchestrationCrew.openOnHost', 'Open this agent on {{host}}.', {
              host: row.hostLabel
            })
          : translate(
              'components.orchestrationCrew.cannotLocate',
              'This host cannot locate this agent. Try again.'
            )
      )
      return
    }
    const session = { workspaceId: target.worktreeId, sessionId: target.sessionId }
    const retry = () => openOrchestrationCrewAgent(row, host, options)
    if (isBotGroupMemberSession(target.sessionId)) {
      await activateAiVaultStructuredSession(
        { structuredSession: session, agent: row.label },
        { feedback, retry },
        host
      )
      return
    }
    const result = await openDesktopStructuredSession(
      { kind: 'history', structuredSession: session },
      { target: host, feedback, retry }
    )
    if (result.kind === 'terminal') {
      await focusTerminal(result.handle, terminalEnvironmentId(host, result), terminalFeedback)
    }
  } catch (error) {
    if (isRuntimeCompatBlockError(error)) {
      feedback.hostCannotOpen(row.label)
    } else if (target?.kind === 'chat') {
      feedback.unavailable(row.label, {
        detail: unreachableOpenFailure(error).detail,
        retry: () => void openOrchestrationCrewAgent(row, host, options)
      })
    } else {
      showLookupFailure('unreachable', row.label, feedback)
    }
  }
}
