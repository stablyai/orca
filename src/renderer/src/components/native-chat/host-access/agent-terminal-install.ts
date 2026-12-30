import type { AgentSessionChatProgram } from '#shared/agent-session/agent-discovery/agent-session-agent-availability'
import { STRUCTURED_AGENT_SESSION_AVAILABILITY_RUNTIME_CAPABILITY as AVAILABILITY } from '#shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { createListenerSet } from '#shared/collections/listener-set'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import { readAgentInventoryForTarget } from '@/lib/agent-session/launch/inventory/agent-detection-target-inventory'
import {
  ORCA_TERMINAL_COMMAND_FINISHED_EVENT,
  type TerminalCommandFinishedEventDetail
} from '@/lib/terminal/output/terminal-command-finished-event'
import {
  acquireHostStructuredAgentAvailability,
  readHostStructuredAgentAvailability,
  subscribeHostStructuredAgentAvailability,
  type HostStructuredAgentAvailabilityOwner
} from '@/runtime/native-chat/agent-catalogs/host-structured-agent-availability'
import { structuredAgentSessionHostKey } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { hostCommandTabIsIdle } from './native-chat-host-command-terminal'

/** The availability feed of a chat's own host; null where that host publishes none.
 *  `status` is a paired host's last verified one. */
export function targetAvailabilityOwner(
  target: RuntimeClientTarget,
  status: RuntimeStatus | null
): HostStructuredAgentAvailabilityOwner | null {
  if (target.kind === 'local') {
    return {
      target,
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      runtimeId: null,
      pairingRevision: undefined
    }
  }
  return status?.capabilities?.includes(AVAILABILITY)
    ? {
        target,
        executionHostId: toRuntimeExecutionHostId(target.environmentId),
        runtimeId: status.runtimeId,
        pairingRevision: getRuntimeEnvironmentRevision(target.environmentId)
      }
    : null
}

/** What the host itself last published; undefined until it has, or from a host that doesn't say. */
function readPublishedChatProgram(
  owner: HostStructuredAgentAvailabilityOwner | null,
  agent: string
): AgentSessionChatProgram | undefined {
  const snapshot =
    owner &&
    readHostStructuredAgentAvailability(
      owner.executionHostId,
      owner.runtimeId,
      owner.pairingRevision
    )
  return snapshot?.state === 'received' ? snapshot.byAgent.get(agent)?.chatProgram : undefined
}

/** An agent on the computer its chats run on, seen from one chat's workspace. */
export type AgentInstallSubject = {
  target: RuntimeClientTarget
  agent: string
  worktreeId: string
}

type RunningInstall = {
  phase: 'running'
  subject: AgentInstallSubject
  /** Null when a paired computer didn't name the terminal; any finished command there then counts. */
  tabId: string | null
  tabSeen: boolean
  ended: boolean
}
export type AgentTerminalInstall = RunningInstall | { phase: 'failed' } | { phase: 'siteOpened' }

const PUBLISH_TIMEOUT_MS = 10_000

// Kept outside the chat views: they are released while the install's terminal is in front.
const installs = new Map<string, AgentTerminalInstall>()
const listeners = createListenerSet()
export const subscribeAgentTerminalInstalls = listeners.subscribe

export function agentInstallKey(target: RuntimeClientTarget, agent: string): string {
  return `${structuredAgentSessionHostKey(target)}\u0000${agent}`
}

export function readAgentTerminalInstall(key: string): AgentTerminalInstall | undefined {
  return installs.get(key)
}

export function setAgentTerminalInstall(
  key: string,
  install: AgentTerminalInstall | undefined
): void {
  if (installs.get(key) === install) {
    return
  }
  if (install) {
    installs.set(key, install)
  } else {
    installs.delete(key)
  }
  watchRunningInstalls()
  listeners.notify()
}

function installTabOpen({ worktreeId }: AgentInstallSubject, tabId: string | null): boolean {
  const tabs = useAppStore.getState().tabsByWorktree[worktreeId]
  return tabs?.some((tab) => tab.id === tabId) === true
}

export function startAgentTerminalInstall(
  subject: AgentInstallSubject,
  tabId: string | null
): void {
  setAgentTerminalInstall(agentInstallKey(subject.target, subject.agent), {
    phase: 'running',
    subject,
    tabId,
    tabSeen: installTabOpen(subject, tabId),
    ended: false
  })
}

function runningInstalls(): RunningInstall[] {
  return [...installs.values()].filter((install) => install.phase === 'running')
}

let stopWatching: (() => void) | null = null
function watchRunningInstalls(): void {
  if (runningInstalls().length === 0) {
    stopWatching?.()
    stopWatching = null
    return
  }
  if (stopWatching) {
    return
  }
  const commandFinished = (event: Event): void => {
    if (!(event instanceof CustomEvent)) {
      return
    }
    const detail: TerminalCommandFinishedEventDetail = event.detail
    for (const install of runningInstalls()) {
      if (
        install.subject.worktreeId === detail.worktreeId &&
        (install.tabId === null || install.tabId === detail.tabId)
      ) {
        void settleEndedInstall(install)
      }
    }
  }
  window.addEventListener(ORCA_TERMINAL_COMMAND_FINISHED_EVENT, commandFinished)
  const stopStore = subscribeAppStoreKeys(['tabsByWorktree'], () => {
    for (const install of runningInstalls()) {
      if (installTabOpen(install.subject, install.tabId)) {
        install.tabSeen = true
      } else if (install.tabSeen && !install.ended) {
        void settleEndedInstall(install)
      }
    }
  })
  stopWatching = () => {
    window.removeEventListener(ORCA_TERMINAL_COMMAND_FINISHED_EVENT, commandFinished)
    stopStore()
  }
}

async function settleEndedInstall(install: RunningInstall): Promise<void> {
  install.ended = true
  const { target, agent } = install.subject
  const program = await checkAgentProgram(install.subject, true)
  const key = agentInstallKey(target, agent)
  // Without an answer nothing is known to have failed; the next look at the chat asks again.
  if (installs.get(key) === install && program !== undefined && program !== 'unknown') {
    setAgentTerminalInstall(key, program === 'missing' ? { phase: 'failed' } : undefined)
  }
}

/** For shells that don't report a finished command, and agents installed somewhere else. */
export async function lookAgainForAgent(subject: AgentInstallSubject): Promise<void> {
  const key = agentInstallKey(subject.target, subject.agent)
  const install = installs.get(key)
  if (install?.phase !== 'running') {
    await checkAgentProgram(subject, false)
  } else if (
    install.ended
      ? !checks.has(key)
      : await hostCommandTabIsIdle(install.subject.worktreeId, install.tabId)
  ) {
    await settleEndedInstall(install)
  }
}

const checks = new Map<string, Promise<AgentSessionChatProgram | undefined>>()
const nextChecks = new Map<string, Promise<AgentSessionChatProgram | undefined>>()

/** The host's fresh answer, or undefined when it couldn't be asked. A press during a check gets one more. */
export function checkAgentProgram(
  subject: AgentInstallSubject,
  userInitiated: boolean
): Promise<AgentSessionChatProgram | undefined> {
  const key = agentInstallKey(subject.target, subject.agent)
  const running = checks.get(key)
  if (running) {
    if (!userInitiated) {
      return running
    }
    const queued =
      nextChecks.get(key) ??
      running.then(() => {
        nextChecks.delete(key)
        return checkAgentProgram(subject, true)
      })
    nextChecks.set(key, queued)
    return queued
  }
  const check = askHostForAgent(subject, userInitiated)
    .catch(() => undefined)
    .finally(() => checks.delete(key))
  checks.set(key, check)
  return check
}

async function askHostForAgent(
  { target, agent, worktreeId }: AgentInstallSubject,
  userInitiated: boolean
): Promise<AgentSessionChatProgram | undefined> {
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const owner = targetAvailabilityOwner(
    target,
    environmentId ? lastVerifiedRuntimeStatus(readRuntimeHostStatusEntry(environmentId)) : null
  )
  if (!owner) {
    return undefined
  }
  const release = acquireHostStructuredAgentAvailability(owner)
  try {
    const store = useAppStore.getState()
    await (environmentId
      ? store.refreshRuntimeDetectedAgents(environmentId, worktreeId, { userInitiated })
      : store.refreshDetectedAgents(worktreeId, { wakeWslDistro: userInitiated, userInitiated }))
    // A refresh can resolve with cached agents after a failure; its recorded outcome says so.
    const inventory = readAgentInventoryForTarget(
      useAppStore.getState(),
      environmentId ? { kind: 'runtime', environmentId, worktreeId } : { kind: 'local', worktreeId }
    )
    if (inventory.state !== 'successful') {
      return undefined
    }
    await nextAvailability(owner)
    return readPublishedChatProgram(owner, agent)
  } finally {
    release()
  }
}

/** Every refresh makes the host publish its agents once more, after the refresh has answered. */
function nextAvailability(owner: HostStructuredAgentAvailabilityOwner): Promise<void> {
  const read = () =>
    readHostStructuredAgentAvailability(
      owner.executionHostId,
      owner.runtimeId,
      owner.pairingRevision
    )
  const before = read()
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      stop()
      resolve()
    }
    const timer = setTimeout(done, PUBLISH_TIMEOUT_MS)
    const stop = subscribeHostStructuredAgentAvailability(() => {
      if (read() !== before) {
        done()
      }
    })
  })
}
