import { useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { agentTabIsWorking } from '../../../../../shared/agent-session/view/agent-handoff-activity'
import { prepareNativeChatCliFork } from '@/lib/agent-session/resume/cli-fork/native-chat-cli-fork-preparation'
import type { NativeChatCliForkSubject } from '@/lib/agent-session/resume/cli-fork/native-chat-cli-fork-preparation'
import {
  rememberBoundedNativeChatCliForkOrigin,
  takeNativeChatCliForkOrigin,
  type NativeChatCliForkOrigin
} from '@/lib/agent-session/resume/cli-fork/native-chat-cli-fork-origins'
import {
  buildAiVaultCliForkStartupForWorktree,
  captureAiVaultCliForkOwner,
  readAiVaultCliForkLaunchSettings
} from '@/lib/agent-session/resume/history/ai-vault-session-fork-startup'
import {
  launchAiVaultSessionAndReveal,
  waitForAiVaultTerminalStartup
} from '@/lib/agent-session/resume/history/launch-ai-vault-session-and-reveal'
import { notifyAiVaultSessionPreparationFailure } from '../../right-sidebar/ai-vault/session-actions/ai-vault-session-launch-feedback'
import { describeAiVaultCliForkFailure } from '../../right-sidebar/ai-vault/session-actions/ai-vault-session-cli-fork'
import { matchesWebSessionIntentOwner } from '@/runtime/web-session-tabs-sync/identity/web-runtime-session-environment'
import {
  onRuntimeEnvironmentsRetired,
  onRuntimeEnvironmentRevisionsChanged
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { resolveNativeChatCliForkIdentity } from './tab-session-history-switch'
import type { NativeChatCliForkIdentity } from './tab-session-history-switch'
import { translate } from '@/i18n/i18n'
import { openDesktopStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { moveStructuredAgentLaunchDraft } from '@/lib/agent-session/launch/structured-agent-session-launch-draft'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/drafts/native-chat-draft-scope'
import type { AppState } from '@/store/types'
import type { AiVaultAgent } from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { TerminalPaneLayoutNode } from '../../../../../shared/workspace-layout/terminal-tab-types'

const pending = new Map<string, AbortController>()
const listeners = new Set<() => void>()
const changed = () => listeners.forEach((listener) => listener())
// A fork normally reports its session within a few seconds. Without a bound, a terminal that
// never does would pin a store subscription for the rest of the app session.
const FORK_ORIGIN_BIND_TIMEOUT_MS = 30_000
type PendingIdentity = Pick<NativeChatCliForkIdentity, 'executionHostScope' | 'sessionId'>
const keyFor = (subject: PendingIdentity) => `${subject.executionHostScope}\0${subject.sessionId}`
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The pane a new tab launched in; a split keeps it on the `first` side. */
function launchedLeafId(node: TerminalPaneLayoutNode | null | undefined): string | undefined {
  return !node ? undefined : node.type === 'leaf' ? node.leafId : launchedLeafId(node.first)
}

/** Binds the chat to the first conversation the fork's own pane reports, so a later one is not mistaken for it. */
function rememberForkOrigin(terminalTabId: string, origin: NativeChatCliForkOrigin) {
  const bind = (state: AppState): boolean => {
    if (!state.unifiedTabsByWorktree[origin.workspaceId]?.some((tab) => tab.id === terminalTabId)) {
      return true
    }
    const leafId = launchedLeafId(state.terminalLayoutsByTabId[terminalTabId]?.root)
    const fork = leafId
      ? state.agentStatusByPaneKey.get(`${terminalTabId}:${leafId}`)?.providerSession?.id
      : undefined
    if (fork) {
      rememberBoundedNativeChatCliForkOrigin(origin.workspaceId, fork, origin)
    }
    return !!fork
  }
  if (bind(useAppStore.getState())) {
    return
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  let stop: (() => void) | null = null
  const finish = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
    stop?.()
    stop = null
  }
  timer = setTimeout(finish, FORK_ORIGIN_BIND_TIMEOUT_MS)
  stop = useAppStore.subscribe((state) => {
    if (bind(state)) {
      finish()
    }
  })
}

const quietOpenFeedback = { unavailable: () => {}, gone: () => {}, hostCannotOpen: () => {} }

/** Opens the chat a still-unsaved "Continue with Terminal Agent" fork came from, if this client made
 *  it, carrying over anything typed into the chat that was standing in for the terminal. */
export async function reopenNativeChatCliForkOrigin(
  terminal: {
    workspaceId: string
    executionHostId: ExecutionHostId
    providerSessionId: string
    agent: string
  },
  standInChatSessionId: string | undefined,
  target: RuntimeClientTarget
): Promise<boolean> {
  const origin = takeNativeChatCliForkOrigin(terminal.workspaceId, terminal.providerSessionId)
  if (!origin) {
    return false
  }
  const opened = await openDesktopStructuredSession(
    { kind: 'history', structuredSession: origin, agent: terminal.agent },
    { target, feedback: quietOpenFeedback }
  )
  if (opened.kind !== 'opened') {
    return false
  }
  if (standInChatSessionId) {
    moveStructuredAgentLaunchDraft(
      {
        sessionId: origin.sessionId,
        worktreeId: origin.workspaceId,
        executionHostId: terminal.executionHostId
      },
      structuredAgentSessionDraftScopeKey(standInChatSessionId)
    )
  }
  return true
}

export function useNativeChatCliForkPending(subject: PendingIdentity | null): boolean {
  return useSyncExternalStore(
    subscribe,
    () => !!subject && pending.has(keyFor(subject)),
    () => false
  )
}

export async function runNativeChatCliFork(args: {
  subject: NativeChatCliForkSubject
  tab: { id: string; worktreeId: string }
  agent: AiVaultAgent
  onComplete?: () => void
}): Promise<void> {
  const { subject, tab } = args
  const key = keyFor({ ...subject, executionHostScope: subject.request.executionHostScope })
  if (pending.has(key)) {
    return
  }
  const owner = captureAiVaultCliForkOwner(subject.request.executionHostScope)
  const controller = new AbortController()
  const isCurrent = () => {
    if (controller.signal.aborted || (owner && !matchesWebSessionIntentOwner(owner))) {
      return false
    }
    const state = useAppStore.getState()
    // The chat's turn may have started while preparation was running; closing it now would drop
    // reasoning that only the live turn holds, so every later checkpoint must see it idle again.
    if (agentTabIsWorking(state.agentStatusByPaneKey.values(), tab.id)) {
      return false
    }
    const source = state.unifiedTabsByWorktree[tab.worktreeId]?.find((item) => item.id === tab.id)
    const current =
      source?.contentType === 'agent-session' && source.entityId === subject.sessionId
        ? resolveNativeChatCliForkIdentity(state, {
            tab,
            nativeChat: { sessionId: subject.sessionId, agent: args.agent }
          })
        : null
    return current?.executionHostScope === subject.request.executionHostScope
  }
  // A working chat has reasoning that has not reached the saved session, so a fork started now
  // would copy a turn that is still in flight and the terminal would never see the rest.
  if (agentTabIsWorking(useAppStore.getState().agentStatusByPaneKey.values(), tab.id)) {
    toast.info(
      translate(
        'components.native-chat.resumeInNewChat.agentBusy',
        'Wait for the current turn to finish, then switch surfaces.'
      )
    )
    args.onComplete?.()
    return
  }
  if (!isCurrent()) {
    return
  }
  const release = () => {
    if (pending.get(key) === controller) {
      pending.delete(key)
      changed()
    }
  }
  const abandon = () => {
    controller.abort()
    release()
  }
  pending.set(key, controller)
  changed()
  const stopSource = useAppStore.subscribe(() => {
    if (!isCurrent()) {
      abandon()
    }
  })
  const retire = (ids: readonly string[]) => {
    if (owner && ids.includes(owner.environmentId)) {
      abandon()
    }
  }
  const stopRetirement = onRuntimeEnvironmentsRetired(retire)
  const stopRevision = onRuntimeEnvironmentRevisionsChanged(retire)
  const stop = () => {
    stopSource()
    stopRetirement()
    stopRevision()
  }
  const retireDestination = (tabId: string | null | undefined) => {
    if (tabId) {
      useAppStore.getState().closeUnifiedTab(tabId, {
        recordInteraction: false,
        preserveWorktreeSelection: true
      })
    }
  }
  try {
    const settings = await readAiVaultCliForkLaunchSettings({
      owner,
      localSettings: useAppStore.getState().settings,
      signal: controller.signal
    })
    const prepared = await prepareNativeChatCliFork(subject, {
      pairingRevision: owner?.pairingRevision,
      isCurrent,
      signal: controller.signal
    })
    if (!isCurrent()) {
      return
    }
    const target = prepared.session
    const startup = buildAiVaultCliForkStartupForWorktree({
      state: useAppStore.getState(),
      worktreeId: subject.workspaceId,
      session: target,
      copied: prepared.copied,
      owner,
      settings
    })
    if (!startup) {
      throw new Error(
        translate(
          'auto.components.tab.bar.nativeChatCliFork.cannotOpenInCli',
          'This session cannot be opened in the CLI.'
        )
      )
    }
    const launched = await launchAiVaultSessionAndReveal(
      { agent: target.agent, worktreeId: subject.workspaceId, ...startup },
      describeAiVaultCliForkFailure
    )
    if (launched.kind === 'failed') {
      return
    }
    if (launched.tabId) {
      rememberForkOrigin(launched.tabId, {
        sessionId: subject.sessionId,
        workspaceId: subject.workspaceId
      })
    }
    if (launched.kind === 'local') {
      // The tab exists before its pane owns a PTY. Closing the chat now would lose it when the
      // terminal never starts; keep the source until the startup command has actually been spent.
      if (!(await waitForAiVaultTerminalStartup(launched.tabId, subject.workspaceId))) {
        retireDestination(launched.tabId)
        toast.error(
          translate(
            'auto.lib.nativeChatCliFork.terminalDidNotStart',
            'The terminal did not start. The chat is still open.'
          )
        )
        return
      }
    }
    // A remote creation can also take long enough for a new turn to start here; never close
    // the source after that turn began, whichever surface received the copy.
    if (!isCurrent()) {
      retireDestination(launched.tabId)
      return
    }
    // The terminal now owns a fork of this conversation; keeping the source chat open would
    // leave two live surfaces whose messages silently diverge.
    const state = useAppStore.getState()
    const source = state.unifiedTabsByWorktree[tab.worktreeId]?.find((item) => item.id === tab.id)
    if (source?.contentType === 'agent-session' && source.entityId === subject.sessionId) {
      state.closeUnifiedTab(tab.id)
    }
  } catch (error) {
    if (pending.get(key) === controller) {
      notifyAiVaultSessionPreparationFailure(
        new Error(readIpcErrorMessage(error)),
        args.agent,
        describeAiVaultCliForkFailure
      )
    }
  } finally {
    stop()
    release()
    args.onComplete?.()
  }
}
