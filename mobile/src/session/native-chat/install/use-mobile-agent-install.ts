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
type TerminalInstall = { phase: 'running'; tabId: string; at: number } | { phase: 'failed' }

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

function positiveSafeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

function refreshAvailabilityRevision(reply: unknown): number | undefined {
  if (typeof reply !== 'object' || reply === null || !('result' in reply)) {
    return undefined
  }
  const { result } = reply
  if (typeof result !== 'object' || result === null || !('availabilityRevision' in result)) {
    return undefined
  }
  return positiveSafeInt(result.availabilityRevision)
}

function snapshotRevision(snapshot: unknown): number | undefined {
  if (typeof snapshot !== 'object' || snapshot === null || !('revision' in snapshot)) {
    return undefined
  }
  return positiveSafeInt(snapshot.revision)
}

/** Asks the host again which agents it has; its next correlated availability frame carries the answer. */
async function refreshHostAgents(client: RpcClient, worktreeId: string): Promise<boolean> {
  const feed = mobileStructuredAgentAvailabilityFeed(client)
  const before = feed.getSnapshot()
  let targetRevision: number | undefined
  let baselineAfterReply: ReturnType<typeof feed.getSnapshot> | null = null
  let seenBeforeReply = false
  let settled = false
  let resolveWait: ((answered: boolean) => void) | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let stop: (() => void) | null = null
  const finish = (answered: boolean): void => {
    if (settled) {
      return
    }
    settled = true
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    stop?.()
    stop = null
    resolveWait?.(answered)
  }
  const matchesTarget = (current: ReturnType<typeof feed.getSnapshot>): boolean => {
    if (targetRevision !== undefined) {
      const revision = snapshotRevision(current)
      return revision !== undefined && revision >= targetRevision
    }
    return baselineAfterReply !== null && current !== baselineAfterReply
  }
  stop = feed.subscribe(() => {
    const current = feed.getSnapshot()
    if (baselineAfterReply !== null) {
      if (matchesTarget(current)) {
        finish(true)
      }
      return
    }
    if (current !== before) {
      seenBeforeReply = true
    }
  })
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
  if (targetRevision !== undefined) {
    if (matchesTarget(current)) {
      finish(true)
      return true
    }
    baselineAfterReply = current
    return new Promise((resolve) => {
      resolveWait = resolve
      timer = setTimeout(() => finish(false), PUBLISH_TIMEOUT_MS)
    })
  }
  baselineAfterReply = current
  return new Promise((resolve) => {
    resolveWait = resolve
    timer = setTimeout(() => finish(seenBeforeReply), PUBLISH_TIMEOUT_MS)
  })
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
  const setInstall = (next: TerminalInstall | undefined): void =>
    setTerminalInstalls((current) => {
      const copy = new Map(current)
      if (next) {
        copy.set(agent, next)
      } else {
        copy.delete(agent)
      }
      return copy
    })
  // An install that brought the agent, wherever it ran, leaves nothing to say.
  if (install && program === 'available') {
    setInstall(undefined)
  }

  const installerProgress = async (tabId: string): Promise<AgentInstallerProgress> => {
    const tab = controller.tabState.sessionTabs.find((entry) => entry.id === tabId)
    if (!tab || !client || tab.type !== 'terminal' || typeof tab.terminal !== 'string') {
      return tab ? 'running' : 'ended'
    }
    const reply = await terminalProcessInspect.request(client, {
      terminal: tab.terminal,
      scanChildProcesses: true
    })
    return agentInstallerProgress(terminalProcessInspect.interpret(reply), agent)
  }
  const command = missing ? agentSessionInstallCommand(agent, gates?.hostPlatform) : null
  const page = missing ? agentSessionInstallPage(agent) : null
  const actionable = missing && Boolean(command || page)
  const activeOwner = useRef<{ client: RpcClient; worktreeId: string; agent: string } | null>(null)
  useEffect(() => {
    activeOwner.current = watching && actionable && client ? { client, worktreeId, agent } : null
    return () => {
      activeOwner.current = null
    }
  }, [watching, actionable, client, worktreeId, agent])
  const isCurrentOwner = (
    expectedClient: RpcClient,
    expectedWorktreeId: string,
    expectedAgent: string
  ): boolean => {
    const owner = activeOwner.current
    return (
      owner !== null &&
      owner.client === expectedClient &&
      owner.worktreeId === expectedWorktreeId &&
      owner.agent === expectedAgent
    )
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
    const progress = await installerProgress(install.tabId)
    if (!isCurrentOwner(client, worktreeId, agent)) {
      return
    }
    if (progress === 'agentInFront') {
      // Found, its frame ends the install; not found says nothing yet, so the install goes on.
      if (Date.now() - agentSoughtAt.current >= AGENT_IN_FRONT_RECHECK_MS) {
        agentSoughtAt.current = Date.now()
        await refreshHostAgents(client, worktreeId)
      }
      return
    }
    if (progress === 'running' || !(await refreshHostAgents(client, worktreeId))) {
      return
    }
    if (!isCurrentOwner(client, worktreeId, agent)) {
      return
    }
    // The frame that ends the wait clears a found agent; still missing here, the install failed.
    const answer = mobileStructuredAgentAvailabilityFeed(client).getSnapshot()
    if (answer.state === 'received' && answer.byAgent.get(agent)?.chatProgram === 'missing') {
      setInstall({ phase: 'failed' })
    }
  }
  const looking = useRef(false)
  const look = useEffectEvent((): void => {
    if (!looking.current) {
      looking.current = true
      void lookNow()
        .catch(() => {})
        .finally(() => {
          looking.current = false
        })
    }
  })
  const installing = install?.phase === 'running'
  const polling = watching && actionable && installing
  useEffect(() => {
    if (watching && actionable) {
      look()
    }
  }, [watching, agent, actionable])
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
        nativeChatTerminalRunner(controller)(command, (tabId) =>
          setInstall({ phase: 'running', tabId, at: Date.now() })
        )
      } else if (page) {
        openExternalLink(page)
      }
    }
  }
}
