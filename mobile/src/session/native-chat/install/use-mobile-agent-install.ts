import { useEffect, useEffectEvent, useRef, useState } from 'react'
import * as z from 'zod'
import { isTuiAgent } from '../../../../../src/shared/agent-launch/catalog/tui-agent-config'
import { tuiAgentDisplayName } from '../../../../../src/shared/agent-launch/catalog/tui-agent-display-names'
import { MANAGED_RUNTIME_INSTALL_MOBILE_RUNTIME_CAPABILITY } from '../../../../../src/shared/agent-launch/installation/managed-runtime-install'
import { AGENT_SESSION_PHONE_AVAILABILITY_RUNTIME_CAPABILITY } from '../../../../../src/shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import {
  agentSessionInstallCommand,
  agentSessionInstallPage
} from '../../../../../src/shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { isAgentSessionHandleProvider } from '../../../../../src/shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  agentInstallerProgress,
  type AgentInstallerProgress
} from '../../../../../src/shared/terminal/pty/lifecycle/agent-installer-progress'
import { useOptionalHostProtocolGates } from '../../../components/host-connection/host-protocol-gates-context'
import { useAppActive } from '../../../hooks/use-now'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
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
import { useMobileManagedInstall } from './use-mobile-managed-install'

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

/** Asks the host again which agents it has; its next availability frame carries the answer. */
async function refreshHostAgents(client: RpcClient, worktreeId: string): Promise<boolean> {
  const feed = mobileStructuredAgentAvailabilityFeed(client)
  const reply = await preflightRefreshAgentsRead.request(client, { worktreeId })
  preflightRefreshAgentsRead.interpret(reply)
  const before = feed.getSnapshot()
  return new Promise((resolve) => {
    const done = (answered: boolean): void => {
      clearTimeout(timer)
      stop()
      resolve(answered)
    }
    const timer = setTimeout(() => done(false), PUBLISH_TIMEOUT_MS)
    const stop = feed.subscribe(() => {
      if (feed.getSnapshot() !== before) {
        done(true)
      }
    })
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
  const managedState = useMobileManagedInstall(client, agent, absent && managed && installs)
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
  const agentSoughtAt = useRef(0)
  const lookNow = async (): Promise<void> => {
    if (!client || !missing) {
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
  const watching = useAppActive() && shown
  useEffect(() => {
    if (watching) {
      look()
    }
  }, [watching, agent])
  useEffect(() => {
    if (!watching || !installing) {
      return
    }
    const timer = setInterval(() => look(), LOOK_INTERVAL_MS)
    return () => clearInterval(timer)
  }, [watching, installing])

  if (managedState && client) {
    const card = mobileManagedInstallCard(name, managedState, t)
    const operationId = managedState.operation?.id
    return (
      card && {
        agent,
        card,
        busy,
        act: () => {
          setBusy(true)
          void (
            card.action?.kind === 'cancel' && operationId
              ? managedCancel
                  .request(client, { agent, operationId })
                  .then((reply) => managedCancel.interpret(reply))
              : managedInstall
                  .request(client, { agent })
                  .then((reply) => managedInstall.interpret(reply))
          )
            .catch((error: unknown) => {
              triggerError()
              controller.feedback.showToast(
                error instanceof Error
                  ? error.message
                  : t('chat.install.failed', 'Installation failed. Try again.')
              )
            })
            .finally(() => setBusy(false))
        }
      }
    )
  }
  if (!missing) {
    return null
  }
  const command = agentSessionInstallCommand(agent, gates?.hostPlatform)
  const page = agentSessionInstallPage(agent)
  if (!command && !page) {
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
