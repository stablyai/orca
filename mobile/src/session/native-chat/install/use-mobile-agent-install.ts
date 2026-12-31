import { useEffect, useEffectEvent, useRef, useState } from 'react'
import * as z from 'zod'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { tuiAgentDisplayName } from '#shared/agent-launch/catalog/tui-agent-display-names'
import { MANAGED_RUNTIME_INSTALL_MOBILE_RUNTIME_CAPABILITY } from '#shared/agent-launch/installation/managed-runtime-install'
import { AGENT_SESSION_PHONE_AVAILABILITY_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import {
  agentSessionInstallCommand,
  agentSessionInstallPage
} from '#shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { isAgentSessionHandleProvider } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  agentInstallerProgress,
  type AgentInstallerProgress
} from '#shared/terminal/pty/lifecycle/agent-installer-progress'
import { useOptionalHostProtocolGates } from '../../../components/host-connection/host-protocol-gates-context'
import { useAppActive } from '../../../hooks/use-now'
import type { Translate } from '../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useRouteShown } from '../../../navigation/route-shown'
import { triggerError } from '../../../platform/haptics/haptics'
import { terminalProcessInspect } from '../../../terminal/host-operations/mobile-terminal-operations'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../transport/rpc/rpc-operation-result-reader'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { useRouteCapability } from '../../../worktree/execution-hosts/use-route-capability'
import { preflightRefreshAgentsRead } from '../../agent-launch/mobile-agent-detection-operations'
import type { MobileSessionActiveContentController } from '../../mobile-session-active-content-controller'
import { openExternalLink } from '../../../platform/external-links/external-link'
import { resolveMobileNativeChatSessionId } from '../conversation/mobile-native-chat-eligibility'
import { nativeChatTerminalRunner } from '../native-chat-terminal-runner'
import {
  mobileStructuredAgentAvailabilityFeed,
  useMobileStructuredAgentAvailability
} from '../agent-session/mobile-structured-agent-availability-feed'
import { useMobileRegisteredAgent } from '../agent-session/use-mobile-registered-agent'
import { useMobileStructuredSessionHostExecutionPhase } from '../agent-session/use-mobile-structured-session-host-execution'
import {
  mobileManagedInstallCard,
  mobileTerminalInstallCard,
  type MobileAgentInstallCard
} from './mobile-agent-install-card'
import { useMobileManagedInstall, type MobileManagedInstall } from './use-mobile-managed-install'

export type MobileAgentInstall = {
  agent: string
  card: MobileAgentInstallCard
  busy: boolean
  act: () => void
}

/** `tabId`: the installer's terminal, which the host made `at`. */
type TerminalInstall =
  | { phase: 'running'; tabId: string; terminal?: string; at: number }
  | { phase: 'failed' }
type RunningInstall = Extract<TerminalInstall, { phase: 'running' }>
type InstallCheck = { progress: AgentInstallerProgress | 'closed'; goneHandle?: string }
type ObservedTab = {
  seen: boolean
  initialTabs?: readonly { id: string }[]
  reconcile: 'idle' | 'pending' | 'absent'
}
const LOOK_INTERVAL_MS = 3_000
const AGENT_IN_FRONT_RECHECK_MS = 15_000
const PUBLISH_TIMEOUT_MS = 10_000
const managedInstallWrite = (method: 'managedRuntime.install' | 'managedRuntime.cancel') =>
  bindDeferredRpcOperation(
    defineRpcOperation({
      name: method,
      method,
      acceptance: 'require-result-or-throw-message',
      barrier: 'after-caller-barrier',
      read: rpcResultVariant('managed-install-written', z.unknown())
    })
  )
const managedInstall = managedInstallWrite('managedRuntime.install')
const managedCancel = managedInstallWrite('managedRuntime.cancel')

async function runManagedInstallAction(
  client: RpcClient,
  agent: string,
  kind: string | undefined,
  operationId: string | undefined
): Promise<void> {
  if (kind === 'cancel' && operationId) {
    managedCancel.interpret(await managedCancel.request(client, { agent, operationId }))
    return
  }
  managedInstall.interpret(await managedInstall.request(client, { agent }))
}

function managedInstallResult(input: {
  agent: string
  name: string
  managedState: MobileManagedInstall
  client: RpcClient
  busy: boolean
  setBusy: (value: boolean) => void
  onError: (message: string) => void
  t: Translate
}): MobileAgentInstall | null {
  const { agent, name, managedState, client, busy, setBusy, onError, t } = input
  const card = mobileManagedInstallCard(name, managedState, t)
  if (!card) {
    return null
  }
  const operationId = managedState.operation?.id
  return {
    agent,
    card,
    busy,
    act: () => {
      setBusy(true)
      void runManagedInstallAction(client, agent, card.action?.kind, operationId)
        .catch((error: unknown) => {
          triggerError()
          onError(
            error instanceof Error
              ? error.message
              : t('chat.install.failed', 'Installation failed. Try again.')
          )
        })
        .finally(() => setBusy(false))
    }
  }
}

const TERMINAL_GONE = /^terminal_(gone|exited|handle_stale|not_found)$/
const field = (v: unknown, k: string): unknown =>
  typeof v === 'object' && v !== null ? Reflect.get(v, k) : undefined
const positiveSafeInt = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : undefined
const refreshAvailabilityRevision = (reply: unknown) =>
  positiveSafeInt(field(field(reply, 'result'), 'availabilityRevision'))
const snapshotRevision = (snapshot: unknown) => positiveSafeInt(field(snapshot, 'revision'))
const isTerminalGoneReply = (reply: unknown): boolean => {
  const err = field(reply, 'ok') === false ? field(reply, 'error') : undefined
  const code = field(err, 'code')
  return (
    (typeof code === 'string' && TERMINAL_GONE.test(code)) ||
    field(err, 'message') === 'terminal_gone'
  )
}

/** Asks the host again which agents it has; its next correlated availability frame carries the answer. */
async function refreshHostAgents(client: RpcClient, worktreeId: string): Promise<boolean> {
  const feed = mobileStructuredAgentAvailabilityFeed(client)
  const before = feed.getSnapshot()
  let targetRevision: number | undefined
  let baselineAfterReply: ReturnType<typeof feed.getSnapshot> | null = null
  let settled = false
  let resolveWait: ((answered: boolean) => void) | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let stop: (() => void) | null = null
  const finish = (answered: boolean): void => {
    if (settled) {
      return
    }
    settled = true
    clearTimeout(timer)
    stop?.()
    resolveWait?.(answered)
  }
  const matchesTarget = (current: ReturnType<typeof feed.getSnapshot>): boolean =>
    targetRevision !== undefined
      ? current !== before && (snapshotRevision(current) ?? 0) >= targetRevision
      : baselineAfterReply !== null && current !== baselineAfterReply
  stop = feed.subscribe(
    () => baselineAfterReply !== null && matchesTarget(feed.getSnapshot()) && finish(true)
  )
  let reply: Awaited<ReturnType<typeof preflightRefreshAgentsRead.request>>
  try {
    reply = await preflightRefreshAgentsRead.request(client, { worktreeId })
    preflightRefreshAgentsRead.interpret(reply)
  } catch (error) {
    finish(false)
    throw error
  }
  targetRevision = refreshAvailabilityRevision(reply)
  const current = feed.getSnapshot()
  if (targetRevision !== undefined && matchesTarget(current)) {
    return (finish(true), true)
  }
  baselineAfterReply = current
  return new Promise((resolve) => {
    resolveWait = resolve
    timer = setTimeout(() => finish(false), PUBLISH_TIMEOUT_MS)
  })
}

const liveTabs = (c: MobileSessionActiveContentController) =>
  c.tabState?.sessionTabsRef?.current ?? c.tabState?.sessionTabs
const tabRevision = (c: MobileSessionActiveContentController) =>
  c.tabReconciliation?.getSessionTabsApplicationRevision?.() ??
  c.tabState?.appliedSessionTabsRevisionRef?.current
const markTabSeen = (t?: ObservedTab) => void (t && ((t.seen = true), (t.reconcile = 'idle')))
const hasReappearedTab = (
  c: MobileSessionActiveContentController,
  tabId: string,
  check: InstallCheck
) => {
  const tab =
    check.progress === 'closed' || check.goneHandle !== undefined
      ? liveTabs(c)?.find((e) => e.id === tabId)
      : undefined
  return Boolean(
    tab &&
    (check.progress === 'closed' || tab.type !== 'terminal' || tab.terminal !== check.goneHandle)
  )
}

function syncObservedTabs(
  map: Map<string, ObservedTab> | null,
  installs: ReadonlyMap<string, TerminalInstall>,
  sessionTabs: readonly { id: string }[] | undefined,
  watching: boolean
): void {
  for (const [tabId, tracked] of map ?? []) {
    if (![...installs.values()].some((e) => e.phase === 'running' && e.tabId === tabId)) {
      map?.delete(tabId)
    } else if (
      !tracked.seen &&
      sessionTabs &&
      (!watching || sessionTabs !== tracked.initialTabs) &&
      sessionTabs.some((e) => e.id === tabId)
    ) {
      markTabSeen(tracked)
    }
  }
}

function absentTabProgress(
  tabId: string,
  tracked: ObservedTab | undefined,
  controller: MobileSessionActiveContentController
): InstallCheck {
  if (!tracked || tracked.seen || tracked.reconcile === 'absent') {
    return { progress: 'closed' }
  }
  const fetchTabs = controller.tabReconciliation?.fetchSessionTabs
  if (tracked.reconcile === 'pending' || !fetchTabs) {
    return { progress: 'running' }
  }
  const revBefore = tabRevision(controller)
  tracked.reconcile = 'pending'
  void fetchTabs().then(
    () => {
      if (tracked.seen || liveTabs(controller)?.some((e) => e.id === tabId)) {
        markTabSeen(tracked)
        return
      }
      const revAfter = tabRevision(controller)
      tracked.reconcile =
        revBefore === undefined || (revAfter !== undefined && revAfter > revBefore)
          ? 'absent'
          : 'idle'
    },
    () => {
      tracked.reconcile = 'idle'
    }
  )
  return { progress: 'running' }
}

/** Setup for a chat whose agent its computer says is missing; null otherwise, an unknown answer included. */
export function useMobileAgentInstall(
  controller: MobileSessionActiveContentController
): MobileAgentInstall | null {
  const t = useMobileTranslation()
  const { client } = controller.connection
  const { worktreeId } = controller.route
  const chat = controller.nativeChat.nativeChatController
  const shown = chat.showNativeChat && chat.nativeChatStructured
  const routeShown = useRouteShown()
  const appActive = useAppActive()
  const watching = appActive && routeShown && shown
  // A pick for the next message counts before the chat's own agent.
  const agent = chat.nativeChatPickedTargetSelection?.agent ?? chat.nativeChatAgent ?? ''
  const name = tuiAgentDisplayName(agent) ?? agent
  const gates = useOptionalHostProtocolGates()
  const publishes = useRouteCapability(AGENT_SESSION_PHONE_AVAILABILITY_RUNTIME_CAPABILITY)
  const installs = useRouteCapability(MANAGED_RUNTIME_INSTALL_MOBILE_RUNTIME_CAPABILITY)
  const phase = useMobileStructuredSessionHostExecutionPhase({
    client,
    sessionId: resolveMobileNativeChatSessionId(controller.selection.activeSessionTab),
    enabled: shown
  })
  const running = phase === 'ready' && agent === chat.nativeChatAgent
  const follows = shown && !running && isTuiAgent(agent) && publishes
  const availability = useMobileStructuredAgentAvailability(client, follows)
  const published = availability.state === 'received' ? availability.byAgent.get(agent) : undefined
  const program = follows && published?.state !== 'refused' ? published?.chatProgram : undefined
  const absent = program === 'missing' || program === 'installable'
  const registered = useMobileRegisteredAgent(client, absent, agent)
  const managed = registered?.managedRuntime === true
  const managedState = useMobileManagedInstall(
    client,
    agent,
    watching && absent && managed && installs
  )
  const missing =
    program === 'missing' &&
    registered !== undefined &&
    !managed &&
    !isAgentSessionHandleProvider(agent)

  const [terminalInstalls, setTerminalInstalls] = useState<ReadonlyMap<string, TerminalInstall>>(
    new Map()
  )
  const [busy, setBusy] = useState(false)
  const install = terminalInstalls.get(agent)
  const setInstall = (next: TerminalInstall | undefined, expected?: TerminalInstall): void =>
    setTerminalInstalls((current) => {
      if (expected && current.get(agent) !== expected) {
        return current
      }
      const copy = new Map(current)
      return next ? copy.set(agent, next) : (copy.delete(agent), copy)
    })
  // An install that brought the agent, wherever it ran, leaves nothing to say.
  if (install && program === 'available') {
    setInstall(undefined)
  }

  const sessionTabs = controller.tabState?.sessionTabs
  const observedTabs = useRef<Map<string, ObservedTab> | null>(null)
  useEffect(
    () => syncObservedTabs(observedTabs.current, terminalInstalls, sessionTabs, watching),
    [terminalInstalls, sessionTabs, watching]
  )
  const installerProgress = async (active: RunningInstall): Promise<InstallCheck> => {
    const tracked = observedTabs.current?.get(active.tabId)
    const tab = liveTabs(controller)?.find((e) => e.id === active.tabId)
    if (!tab && (!tracked || tracked.seen)) {
      return { progress: 'closed' }
    }
    if (tab) {
      markTabSeen(tracked)
    }
    const handle = tab
      ? tab.type === 'terminal'
        ? (tab.terminal ?? active.terminal)
        : undefined
      : active.terminal
    if (client && typeof handle === 'string') {
      const reply = await terminalProcessInspect.request(client, {
        terminal: handle,
        scanChildProcesses: true
      })
      if (isTerminalGoneReply(reply)) {
        return { progress: 'ended', goneHandle: handle }
      }
      const seen = terminalProcessInspect.interpret(reply)
      if (seen) {
        return { progress: agentInstallerProgress(seen, agent) }
      }
    }
    return tab ? { progress: 'running' } : absentTabProgress(active.tabId, tracked, controller)
  }
  const command = missing ? agentSessionInstallCommand(agent, gates?.hostPlatform) : null
  const page = missing ? agentSessionInstallPage(agent) : null
  const actionable = missing && Boolean(command || page)
  const activeOwner = useRef<[RpcClient, string, string, TerminalInstall | undefined] | null>(null)
  useEffect(() => {
    activeOwner.current =
      watching && actionable && client ? [client, worktreeId, agent, install] : null
    return () => void (activeOwner.current = null)
  }, [watching, actionable, client, worktreeId, agent, install])
  const isCurrentOwner = (c: RpcClient, w: string, a: string, expected?: TerminalInstall) => {
    const o = activeOwner.current
    return o !== null && o[0] === c && o[1] === w && o[2] === a && (!expected || o[3] === expected)
  }
  const agentSoughtAt = useRef(0)
  const lookNow = async (): Promise<void> => {
    if (!client || !actionable || !isCurrentOwner(client, worktreeId, agent)) {
      return
    }
    if (install?.phase !== 'running') {
      await refreshHostAgents(client, worktreeId)
      return
    }
    if (Date.now() - install.at < LOOK_INTERVAL_MS) {
      return
    }
    const check = await installerProgress(install)
    if (!isCurrentOwner(client, worktreeId, agent, install)) {
      return
    }
    if (check.progress === 'agentInFront') {
      // Found, its frame ends the install; not found says nothing yet, so the install goes on.
      if (Date.now() - agentSoughtAt.current >= AGENT_IN_FRONT_RECHECK_MS) {
        agentSoughtAt.current = Date.now()
        await refreshHostAgents(client, worktreeId)
      }
      return
    }
    if (
      check.progress === 'running' ||
      !(await refreshHostAgents(client, worktreeId)) ||
      !isCurrentOwner(client, worktreeId, agent, install)
    ) {
      return
    }
    if (hasReappearedTab(controller, install.tabId, check)) {
      markTabSeen(observedTabs.current?.get(install.tabId))
      return
    }
    // The frame that ends the wait clears a found agent; still missing here, the install failed.
    const answer = mobileStructuredAgentAvailabilityFeed(client).getSnapshot()
    if (answer.state === 'received' && answer.byAgent.get(agent)?.chatProgram === 'missing') {
      setInstall({ phase: 'failed' }, install)
    }
  }
  const looking = useRef(false)
  const look = useEffectEvent((): void => {
    if (!looking.current) {
      looking.current = true
      void lookNow()
        .catch(() => {})
        .finally(() => (looking.current = false))
    }
  })
  const polling = watching && actionable && install?.phase === 'running'
  useEffect(() => void (watching && actionable && look()), [watching, agent, actionable])
  useEffect(() => {
    if (!polling) {
      return
    }
    const timer = setInterval(() => look(), LOOK_INTERVAL_MS)
    return () => clearInterval(timer)
  }, [polling])

  if (managedState && client) {
    return managedInstallResult({
      agent,
      name,
      managedState,
      client,
      busy,
      setBusy,
      onError: controller.feedback.showToast,
      t
    })
  }
  if (!actionable) {
    return null
  }
  return {
    agent,
    card: mobileTerminalInstallCard(name, install?.phase ?? null, Boolean(command), t),
    busy: false,
    act: () => {
      if (command) {
        nativeChatTerminalRunner(controller)(command, (tabId, terminal) => {
          ;(observedTabs.current ??= new Map()).set(tabId, {
            seen: false,
            initialTabs: controller.tabState?.sessionTabs,
            reconcile: 'idle'
          })
          setInstall({ phase: 'running', tabId, terminal: terminal ?? undefined, at: Date.now() })
        })
      } else if (page) {
        openExternalLink(page)
      }
    }
  }
}
