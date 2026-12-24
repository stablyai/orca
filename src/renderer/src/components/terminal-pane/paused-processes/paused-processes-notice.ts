import { toast } from 'sonner'
import type {
  PausedProcessTree,
  PausedProcessTreeAction,
  PausedProcessTreeOutcome
} from '../../../../../shared/terminal/pty/admission/paused-process-tree'
import { TRAILING_ACTIONS_CLASS_NAMES } from '@/components/ui/sonner'
import { getIntlLocale, translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'

/** The paired host of every tree still paused at the last read, by tree id; null is this app's own host. */
const hostByTreeId = new Map<string, string | null>()
const settling = new Set<string>()

export function pausedProcessesNoticeId(treeId: string): string {
  return `paused-processes:${treeId}`
}

function forget(treeId: string): void {
  hostByTreeId.delete(treeId)
  toast.dismiss(pausedProcessesNoticeId(treeId))
}

/** Matches the notices to what a host still has paused, so one closed without an answer comes back. */
export async function refreshPausedProcessesNotices(environmentId: string | null): Promise<void> {
  let trees: PausedProcessTree[]
  try {
    ;({ trees } = await callRuntimeRpc<{ trees: PausedProcessTree[] }>(
      runtimeTargetForOwnerEnvironment(environmentId),
      'terminalDaemon.pausedProcesses',
      undefined,
      { background: true }
    ))
  } catch {
    // An older host has no such call; an unreachable one is read again when it reconnects.
    return
  }
  const listed = new Set(trees.map(({ id }) => id))
  for (const [treeId, host] of hostByTreeId) {
    if (host === environmentId && !listed.has(treeId)) {
      forget(treeId)
    }
  }
  for (const tree of trees) {
    hostByTreeId.set(tree.id, environmentId)
    if (!settling.has(tree.id)) {
      showPausedProcessesNotice(tree, (action) => settle(environmentId, tree.id, action))
    }
  }
}

/** This app's host, and any paired host whose notice may have been closed or answered elsewhere. */
export function refreshOpenPausedProcessesNotices(): void {
  for (const environmentId of new Set([null, ...hostByTreeId.values()])) {
    void refreshPausedProcessesNotices(environmentId)
  }
}

async function settle(
  environmentId: string | null,
  treeId: string,
  action: PausedProcessTreeAction
): Promise<void> {
  settling.add(treeId)
  try {
    const { outcome } = await callRuntimeRpc<{ outcome: PausedProcessTreeOutcome }>(
      runtimeTargetForOwnerEnvironment(environmentId),
      'terminalDaemon.settlePausedProcesses',
      { id: treeId, action }
    )
    if (outcome === 'unsettled') {
      throw new Error('paused_processes_unsettled')
    }
    forget(treeId)
  } catch {
    toast.error(
      action === 'kill'
        ? translate('pausedProcesses.killFailed', 'Couldn’t kill the paused processes. Try again.')
        : translate(
            'pausedProcesses.resumeFailed',
            'Couldn’t resume the paused processes. Try again.'
          )
    )
    settling.delete(treeId)
    await refreshPausedProcessesNotices(environmentId)
  } finally {
    settling.delete(treeId)
  }
}

export function showPausedProcessesNotice(
  tree: PausedProcessTree,
  onSettle: (action: PausedProcessTreeAction) => Promise<void>
): void {
  toast.warning(
    tree.title
      ? translate('pausedProcesses.title', 'Orca paused runaway processes in “{{terminal}}”', {
          terminal: tree.title
        })
      : translate('pausedProcesses.titleUnnamed', 'Orca paused runaway processes in a terminal'),
    {
      id: pausedProcessesNoticeId(tree.id),
      description: translate(
        'pausedProcesses.description',
        'The terminal kept starting new processes, so Orca paused them ({{processes}}). They still use memory. Kill them to free it, or resume them if you expected this.',
        { processes: tree.processCount.toLocaleString(getIntlLocale()) }
      ),
      duration: Infinity,
      classNames: TRAILING_ACTIONS_CLASS_NAMES,
      action: {
        label: translate('pausedProcesses.kill', 'Kill'),
        onClick: () => void onSettle('kill')
      },
      cancel: {
        label: translate('pausedProcesses.resume', 'Resume'),
        onClick: () => void onSettle('resume')
      }
    }
  )
}
