import { useCallback, useMemo } from 'react'
import { useNativeChatViewGuard } from '../pane/ownership/native-chat-view-memory'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { persistAgentLaunchTabOrder } from '@/lib/agent-session/launch/pane/launch-agent-tab-order'
import { createWebRuntimeSessionTerminalOnHost } from '@/runtime/hosted-terminals/creation/web-runtime-terminal-creation'
import { notifyWebRuntimeTerminalCreateFailure } from '@/runtime/hosted-terminals/creation/web-runtime-terminal-create-failure-notice'
import { inspectRuntimeTerminalProcess } from '@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection'
import { startStoppedWslHostForUserAct } from '@/runtime/hosts/wsl/wsl-host-user-start'
import { BoundedMap } from '#shared/collections/bounded-map'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  agentInstallerProgress,
  type AgentInstallerProgress
} from '#shared/terminal/pty/lifecycle/agent-installer-progress'
import { collectLeafIds } from '#shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import {
  inspectionShowsSameRunningCommand,
  parseExpectedCommandInvocation
} from './host-command-invocation-match'

const COMMAND_RUNNING_PROBE_TIMEOUT_MS = 1_500
const STARTUP_DELIVERY_GRACE_MS = 1_500
const UNBOUND_TAB_GRACE_MS = 3_000

// Tracks open setup/login terminals per host, workspace, command, and account env so repeat presses
// while that command is still running focus it instead of spawning a duplicate listener
// (e.g., two `codex login` processes colliding on 127.0.0.1:1455).
export type HostCommandTab = { tabId: string; createdAt: number; leafId?: string }
const openCommandTabs = new BoundedMap<string, HostCommandTab>({
  maxEntries: 32
})
const inFlightCommandKeys = new Set<string>()

function hostCommandKey(
  environmentId: string | null,
  worktreeId: string,
  command: string,
  env: Record<string, string> | undefined
): string {
  const envKey = env
    ? JSON.stringify(Object.entries(env).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    : ''
  return `${environmentId ?? 'local'}\0${worktreeId}\0${command}\0${envKey}`
}

async function isCommandTabStillRunning(
  worktreeId: string,
  command: string,
  entry: { tabId: string; createdAt: number }
): Promise<boolean> {
  const store = useAppStore.getState()
  const tab = store.tabsByWorktree[worktreeId]?.find((t) => t.id === entry.tabId)
  if (!tab) {
    return false
  }
  if (
    store.pendingStartupByTabId[tab.id] !== undefined ||
    Date.now() - entry.createdAt < STARTUP_DELIVERY_GRACE_MS
  ) {
    return true
  }
  const expected = parseExpectedCommandInvocation(command)
  if (!expected) {
    return false
  }
  const ptyId = tab.ptyId ?? store.ptyIdsByTabId[tab.id]?.[0] ?? null
  if (!ptyId) {
    return Date.now() - entry.createdAt < UNBOUND_TAB_GRACE_MS
  }
  const inspection = await withTimeout(
    inspectRuntimeTerminalProcess(ptyId, {
      scanChildProcesses: true,
      includeForegroundCommandLines: true
    }).catch(() => null),
    COMMAND_RUNNING_PROBE_TIMEOUT_MS,
    null
  )
  return inspectionShowsSameRunningCommand(inspection, expected)
}

/** The terminal `open` last used for `command`; undefined when a paired computer didn't name it. */
export function readHostCommandTab(
  target: RuntimeClientTarget,
  worktreeId: string,
  command: string
): HostCommandTab | undefined {
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  return openCommandTabs.get(hostCommandKey(environmentId, worktreeId, command, undefined))
}

/** Captures the command's pane at creation, before any split can occur. */
function hostCommandTab(tabId: string, leafId?: string): HostCommandTab {
  const root = leafId ? undefined : useAppStore.getState().terminalLayoutsByTabId[tabId]?.root
  const paneLeafId = leafId || (root?.type === 'leaf' ? root.leafId : undefined)
  return { tabId, createdAt: Date.now(), leafId: paneLeafId }
}

export function isHostCommandPane(command: HostCommandTab, paneKey: string): boolean {
  const pane = parsePaneKey(paneKey)
  return pane?.tabId === command.tabId && pane.leafId === command.leafId
}

export async function readAgentInstallerProgress(
  worktreeId: string,
  command: HostCommandTab,
  agent: string
): Promise<AgentInstallerProgress> {
  const { tabId, createdAt, leafId } = command
  if (Date.now() - createdAt < UNBOUND_TAB_GRACE_MS) {
    return 'running'
  }
  const store = useAppStore.getState()
  const tab = store.tabsByWorktree[worktreeId]?.find((entry) => entry.id === tabId)
  const layout = store.terminalLayoutsByTabId[tabId]
  if (!tab || (leafId && layout?.root && !collectLeafIds(layout.root).includes(leafId))) {
    return 'ended'
  }
  const ptyId = leafId
    ? (layout?.ptyIdsByLeafId?.[leafId] ?? (layout?.root?.type === 'leaf' ? tab.ptyId : undefined))
    : tab.ptyId
  if (!ptyId || store.pendingStartupByTabId[tabId] !== undefined) {
    return 'running'
  }
  const inspection = await withTimeout(
    inspectRuntimeTerminalProcess(ptyId, { scanChildProcesses: true }).catch(() => null),
    COMMAND_RUNNING_PROBE_TIMEOUT_MS,
    null
  )
  return agentInstallerProgress(inspection, agent)
}

export type NativeChatHostCommandTerminal = {
  opening: boolean
  /** `readEnv` runs once the press is admitted and its host is up. */
  open: (
    command: string,
    readEnv?: () => Promise<Record<string, string> | undefined>
  ) => Promise<boolean>
}

/** Opens a visible terminal on the chat's own host running a setup command; null without a workspace. */
export function useNativeChatHostCommandTerminal(input: {
  target: RuntimeClientTarget
  worktreeId: string | null
  groupId?: string
}): NativeChatHostCommandTerminal | null {
  const { worktreeId, groupId } = input
  const environmentId = input.target.kind === 'environment' ? input.target.environmentId : null
  // Kept with the chat tab, read synchronously: a notice and a transcript row can both press, and a view that
  // replaced a released one must not open a second terminal.
  const [opening, setOpening, readOpening] = useNativeChatViewGuard('host-command-terminal', false)
  const open = useCallback(
    (command: string, readEnv?: () => Promise<Record<string, string> | undefined>) => {
      if (!worktreeId || readOpening()) {
        return Promise.resolve(false)
      }
      setOpening(true)
      let inFlightKey: string | null = null
      return (async () => {
        if (environmentId && !(await startStoppedWslHostForUserAct(environmentId))) {
          return false
        }
        const env = await readEnv?.()
        const key = hostCommandKey(environmentId, worktreeId, command, env)
        if (inFlightCommandKeys.has(key)) {
          return false
        }
        inFlightKey = key
        inFlightCommandKeys.add(key)
        const existing = openCommandTabs.get(key)
        if (existing) {
          if (await isCommandTabStillRunning(worktreeId, command, existing)) {
            const store = useAppStore.getState()
            if (store.tabsByWorktree[worktreeId]?.some((t) => t.id === existing.tabId)) {
              store.setActiveTab(existing.tabId)
              store.setActiveTabType('terminal', worktreeId)
              return true
            }
          }
          openCommandTabs.delete(key)
        }
        if (environmentId) {
          const outcome = await createWebRuntimeSessionTerminalOnHost(
            {
              worktreeId,
              environmentId,
              targetGroupId: groupId,
              command,
              ...(env && { env }),
              viewMode: 'terminal',
              activate: true
            },
            { notifyFailure: false }
          )
          if (outcome.status === 'failed') {
            notifyWebRuntimeTerminalCreateFailure(outcome.message, { environmentId, worktreeId })
            return false
          }
          if (outcome.mirroredTabId) {
            openCommandTabs.set(key, hostCommandTab(outcome.mirroredTabId, outcome.leafId))
          }
        } else {
          const store = useAppStore.getState()
          const tab = store.createTab(worktreeId, groupId, undefined, {
            pendingStartup: { command, ...(env && { env }) },
            viewMode: 'terminal'
          })
          openCommandTabs.set(key, hostCommandTab(tab.id))
          store.setActiveTabType('terminal', worktreeId)
          persistAgentLaunchTabOrder(worktreeId, tab.id)
        }
        return true
      })()
        .catch(() => {
          toast.error(
            translate(
              'auto.store.slices.worktrees.localBaseRefUnshallowFailed',
              'Could not open a terminal for this workspace'
            )
          )
          return false
        })
        .finally(() => {
          if (inFlightKey !== null) {
            inFlightCommandKeys.delete(inFlightKey)
          }
          setOpening(false)
        })
    },
    [worktreeId, groupId, environmentId, readOpening, setOpening]
  )
  return useMemo(() => (worktreeId ? { opening, open } : null), [worktreeId, opening, open])
}
