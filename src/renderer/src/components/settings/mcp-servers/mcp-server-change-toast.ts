// After a change to a host's servers, or after a host starts: a restart for the host's running
// terminal sessions that still have the old list.
import { toast } from 'sonner'
import { staleMcpTerminalMenu } from './StaleMcpTerminalMenu'
import { translate } from '@/i18n/i18n'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { errorMessage } from '#shared/errors/error-message'
import { emitMcpStaleSessionsRestartedEvent } from '@/lib/mcp-servers-changed-window-event'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  readStaleMcpSessions,
  restartStaleMcpSessions
} from '@/runtime/mcp-servers/mcp-servers-client'

// One toast for a run of changes: the newest replaces the last instead of stacking.
const TOAST_ID = 'mcp-servers-changed'
// Apart from the above: sonner keeps the error look when a plain toast reuses an id.
const PARTIAL_TOAST_ID = 'mcp-servers-partly-changed'
// Monotonic sequence guard so a slow remote stale-session read never overwrites a newer toast.
let changeToastSeq = 0

function changeToastDescription(restartable: number, busy: number): string {
  if (restartable === 0 && busy > 0) {
    return translate(
      'settings.mcpServers.toast.newSessionsAllBusy',
      'Applies to new sessions. {{count}} running sessions are still working.',
      {
        count: busy,
        defaultValue_one: 'Applies to new sessions. {{count}} running session is still working.'
      }
    )
  }
  if (restartable > 0 && busy > 0) {
    return translate(
      'settings.mcpServers.toast.newSessionsSomeBusy',
      'Applies to new sessions. {{count}} are still working.',
      {
        count: busy,
        defaultValue_one: 'Applies to new sessions. {{count}} is still working.'
      }
    )
  }
  return translate('settings.mcpServers.toast.newSessions', 'Applies to new sessions')
}

export async function showMcpServerChangeToast(
  target: RuntimeClientTarget,
  title: string,
  /** Why the change stopped partway; leads the toast, with what did change below it. */
  failure?: string
): Promise<void> {
  const seq = ++changeToastSeq
  const show = (description: string, restart: ReturnType<typeof restartAction>): void => {
    if (failure === undefined) {
      toast(title, { id: TOAST_ID, description, action: undefined, ...restart })
    } else {
      toast.error(failure, {
        id: PARTIAL_TOAST_ID,
        description: title,
        action: undefined,
        ...restart
      })
    }
  }
  toast.dismiss(failure === undefined ? PARTIAL_TOAST_ID : TOAST_ID)
  // Show immediately without blocking on a potentially slow remote stale-session probe.
  show(translate('settings.mcpServers.toast.newSessions', 'Applies to new sessions'), {})
  const stale = await readStaleMcpSessions(target).catch(() => null)
  if (seq !== changeToastSeq || !stale) {
    return
  }
  const busy = stale.busy ?? 0
  if (stale.restartable === 0 && busy === 0) {
    return
  }
  show(
    changeToastDescription(stale.restartable, busy),
    restartAction(target, stale.restartable, busy)
  )
}

/**
 * After a host starts: its agent terminals still on an older list. Those that outlived its restart
 * lost every server that goes through its relay with the old run. Nothing when there are none.
 * Returns `'shown'` when the startup toast is open, `'none'` when nothing is stale, `'failed'` when
 * the host couldn't be asked.
 */
export async function showMcpStaleTerminalsToast(
  target: RuntimeClientTarget,
  hostName: string | null,
  current: () => boolean,
  onDismiss: () => void,
  refresh: () => Promise<boolean>
): Promise<'shown' | 'none' | 'failed'> {
  const stale = await readStaleMcpSessions(target).catch(() => null)
  if (!current() || !stale) {
    return stale === null ? 'failed' : 'none'
  }
  if (stale.count === 0) {
    // An earlier run's offer, if still up, has nothing left to restart.
    toast.dismiss(mcpStaleTerminalsToastId(target))
    return 'none'
  }
  const count = stale.count
  const busy = stale.busy ?? 0
  const title =
    hostName === null
      ? translate(
          'settings.mcpServers.toast.staleTerminals',
          '{{count}} agent terminals use an older MCP setup',
          { count, defaultValue_one: '{{count}} agent terminal uses an older MCP setup' }
        )
      : translate(
          'settings.mcpServers.toast.staleTerminalsOnHost',
          '{{count}} agent terminals on {{host}} use an older MCP setup',
          {
            count,
            host: hostName,
            defaultValue_one: '{{count}} agent terminal on {{host}} uses an older MCP setup'
          }
        )
  const message = staleTerminalsRestartLine(count, stale.restartable, busy)
  toast(title, {
    id: mcpStaleTerminalsToastId(target),
    description: stale.panes?.length
      ? staleMcpTerminalMenu(message, target, stale.panes, refresh)
      : message,
    // Their tools stay broken until they restart, so the offer waits to be seen.
    duration: Infinity,
    closeButton: true,
    action: undefined,
    onDismiss,
    ...restartAction(target, stale.restartable, busy)
  })
  return 'shown'
}

/** What restarting does for them: the button resumes idle ones with a conversation, while busy or
 *  non-resumable ones wait for the user. */
function staleTerminalsRestartLine(count: number, restartable: number, busy: number): string {
  if (restartable === 0 && busy > 0) {
    return translate(
      'settings.mcpServers.toast.staleTerminalsAllBusy',
      '{{count}} running sessions are still working. Restart them when idle to reconnect Orca’s MCP servers.',
      {
        count: busy,
        defaultValue_one:
          '{{count}} running session is still working. Restart it when idle to reconnect Orca’s MCP servers.'
      }
    )
  }
  if (restartable > 0 && busy > 0) {
    const manual = Math.max(0, count - restartable - busy)
    if (manual > 0) {
      return translate(
        'settings.mcpServers.toast.staleTerminalsRestartSomeAndBusy',
        '{{restartable}} idle can be resumed here, {{busy}} still working, and {{count}} to restart yourself.',
        {
          restartable,
          busy,
          count: manual,
          defaultValue_one:
            '{{restartable}} idle can be resumed here, {{busy}} still working, and 1 to restart yourself.'
        }
      )
    }
    return translate(
      'settings.mcpServers.toast.staleTerminalsRestartIdleBusy',
      '{{restartable}} idle can be resumed here. {{count}} are still working.',
      {
        restartable,
        count: busy,
        defaultValue_one: '{{restartable}} idle can be resumed here. {{count}} is still working.'
      }
    )
  }
  if (restartable >= count) {
    return translate(
      'settings.mcpServers.toast.staleTerminalsRestart',
      'Restart them to reconnect Orca’s MCP servers.',
      { count, defaultValue_one: 'Restart it to reconnect Orca’s MCP servers.' }
    )
  }
  if (restartable === 0) {
    return translate(
      'settings.mcpServers.toast.staleTerminalsRestartManual',
      'Restart them yourself to reconnect Orca’s MCP servers.',
      { count, defaultValue_one: 'Restart it yourself to reconnect Orca’s MCP servers.' }
    )
  }
  return translate(
    'settings.mcpServers.toast.staleTerminalsRestartSome',
    '{{restartable}} can be resumed here. Restart the other {{count}} yourself.',
    {
      count: count - restartable,
      restartable,
      defaultValue_one: '{{restartable}} can be resumed here. Restart the other one yourself.'
    }
  )
}

export const mcpStaleTerminalsToastId = (target: RuntimeClientTarget): string =>
  `mcp-stale-terminals:${target.kind === 'local' ? 'local' : target.environmentId}`

function showRestartOutcomeToast(restarted: number, skipped: number): void {
  if (restarted > 0 && skipped > 0) {
    toast(
      translate('settings.mcpServers.toast.restarted', 'Restarted {{count}} sessions', {
        count: restarted,
        defaultValue_one: 'Restarted {{count}} session'
      }),
      {
        description: translate(
          'settings.mcpServers.toast.restartedSkippedDetail',
          '{{count}} sessions were skipped because they are still working or can’t be resumed.',
          {
            count: skipped,
            defaultValue_one:
              '{{count}} session was skipped because it is still working or can’t be resumed.'
          }
        )
      }
    )
    return
  }
  if (restarted > 0) {
    toast.success(
      translate('settings.mcpServers.toast.restarted', 'Restarted {{count}} sessions', {
        count: restarted,
        defaultValue_one: 'Restarted {{count}} session'
      })
    )
    return
  }
  if (skipped > 0) {
    toast(translate('settings.mcpServers.toast.restartNone', 'No sessions were restarted'), {
      description: translate(
        'settings.mcpServers.toast.restartedSkippedDetail',
        '{{count}} sessions were skipped because they are still working or can’t be resumed.',
        {
          count: skipped,
          defaultValue_one:
            '{{count}} session was skipped because it is still working or can’t be resumed.'
        }
      )
    })
  }
}

function restartAction(target: RuntimeClientTarget, restartable: number, busy = 0) {
  if (restartable === 0) {
    return {}
  }
  const label =
    busy > 0
      ? translate('settings.mcpServers.toast.restartIdle', 'Restart {{count}} idle sessions', {
          count: restartable,
          defaultValue_one: 'Restart {{count}} idle session'
        })
      : translate('settings.mcpServers.toast.restart', 'Restart {{count}} sessions', {
          count: restartable,
          defaultValue_one: 'Restart {{count}} session'
        })
  return {
    action: {
      label,
      onClick: () => {
        void restartStaleMcpSessions(target).then(({ restarted, skipped }) => {
          showRestartOutcomeToast(restarted, skipped)
          emitMcpStaleSessionsRestartedEvent(getRuntimeTargetHostId(target))
        }, showRestartFailureToast)
      }
    }
  }
}

// The bot tools client and its connector reads load only for this rare failure.
function showRestartFailureToast(error: unknown): void {
  void import('@/components/bots/tools/bot-tools-client').then(
    ({ botToolErrorMessage }) => toast.error(botToolErrorMessage(error)),
    () => toast.error(errorMessage(error))
  )
}
