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
import { BoundedMap } from '../../../../../shared/collections/bounded-map'
import { withTimeout } from '../../../../../shared/concurrency/promise-timeout-fallback'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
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
const openCommandTabs = new BoundedMap<string, { tabId: string; createdAt: number }>({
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

/** The caller already told the user why this terminal must not open. */
export class HostCommandCancelled extends Error {}

export type HostCommandTerminalOptions = {
  /** Local tab shell. Pair with `forceHostRuntime` when the workspace would otherwise enter WSL. */
  shellOverride?: string
  /** Remote Windows shell, sent only when the host can apply one. */
  shell?: string
  /** Keep a Windows shell on the host when the project runtime would otherwise enter WSL. */
  forceHostRuntime?: boolean
}

/** Opens a visible terminal in `worktreeId` on that host running `command`; null `environmentId` is this app.
 *  A command function runs after `readEnv`, so the line can use what that read just resolved. */
export function openHostCommandTerminal(
  environmentId: string | null,
  worktreeId: string,
  groupId: string | undefined,
  command: string | (() => string | null),
  readEnv?: () => Promise<Record<string, string> | undefined>,
  options?: HostCommandTerminalOptions
): Promise<boolean> {
  let inFlightKey: string | null = null
  return (async () => {
    if (environmentId && !(await startStoppedWslHostForUserAct(environmentId))) {
      return false
    }
    const env = await readEnv?.()
    const line = typeof command === 'function' ? command() : command
    if (!line) {
      throw new HostCommandCancelled()
    }
    const key = hostCommandKey(environmentId, worktreeId, line, env)
    if (inFlightCommandKeys.has(key)) {
      return false
    }
    inFlightKey = key
    inFlightCommandKeys.add(key)
    const existing = openCommandTabs.get(key)
    if (existing) {
      if (await isCommandTabStillRunning(worktreeId, line, existing)) {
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
          command: line,
          ...(env && { env }),
          ...(options?.shell && { shell: options.shell }),
          ...(options?.forceHostRuntime ? { forceHostRuntime: true } : {}),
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
        openCommandTabs.set(key, { tabId: outcome.mirroredTabId, createdAt: Date.now() })
      }
    } else {
      const store = useAppStore.getState()
      const tab = store.createTab(worktreeId, groupId, options?.shellOverride, {
        pendingStartup: { command: line, ...(env && { env }) },
        viewMode: 'terminal',
        ...(options?.forceHostRuntime ? { forceHostRuntime: true } : {})
      })
      openCommandTabs.set(key, { tabId: tab.id, createdAt: Date.now() })
      store.setActiveTabType('terminal', worktreeId)
      persistAgentLaunchTabOrder(worktreeId, tab.id)
    }
    return true
  })()
    .catch((error: unknown) => {
      if (error instanceof HostCommandCancelled) {
        return false
      }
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
    })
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
      return openHostCommandTerminal(environmentId, worktreeId, groupId, command, readEnv).finally(
        () => setOpening(false)
      )
    },
    [worktreeId, groupId, environmentId, readOpening, setOpening]
  )
  return useMemo(() => (worktreeId ? { opening, open } : null), [worktreeId, opening, open])
}
