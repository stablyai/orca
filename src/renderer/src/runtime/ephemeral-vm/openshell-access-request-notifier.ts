import { toast } from 'sonner'
import { useAppStore } from '../../store'
import { subscribeAppStoreKeys } from '../../store/use-app-store-keys'
import { translate } from '@/i18n/i18n'
import { openShellAvailable } from './openshell-availability'
import type {
  OpenShellAccessRequest,
  OpenShellRuleChunk
} from '#shared/remote-runtime/openshell/openshell-access-requests'
import {
  refreshOpenShellAccessRequests,
  watchOpenShellAccessRequests
} from './openshell-access-request-poller'
import { readIpcErrorDetailOrName } from '../errors/ipc-error'

export const OPENSHELL_SETTINGS_SECTION_ID = 'openshell'

export function openOpenShellSettings(): void {
  const { openSettingsPage, openSettingsTarget } = useAppStore.getState()
  // Target first: from a secondary window, openSettingsPage forwards the current target to main.
  openSettingsTarget({
    pane: 'experimental',
    repoId: null,
    sectionId: OPENSHELL_SETTINGS_SECTION_ID
  })
  openSettingsPage()
}

// Module level so a failed decision can let the next poll raise its toast again.
const notified = new Set<string>()

export async function decideOpenShellAccessRequest(
  request: Pick<OpenShellAccessRequest, 'runtimeId'>,
  rule: Pick<OpenShellRuleChunk, 'chunkId'>,
  decision: 'approve' | 'reject'
): Promise<boolean> {
  const result = await window.api.ephemeralVm
    .decideOpenShellAccessRequest({
      runtimeId: request.runtimeId,
      chunkId: rule.chunkId,
      decision
    })
    .catch((error: unknown) => ({ ok: false as const, error: readIpcErrorDetailOrName(error) }))
  if (result.ok) {
    toast.dismiss(`openshell-access-${rule.chunkId}`)
  } else {
    // Approving from a toast closes it, so let the next poll show it again to retry.
    notified.delete(rule.chunkId)
    toast.error(
      translate(
        'auto.runtime.openShellAccess.decisionFailed',
        'OpenShell did not apply that: {{error}}',
        {
          error: result.error
        }
      )
    )
  }
  return result.ok
}

function showAccessRequestToast(request: OpenShellAccessRequest, rule: OpenShellRuleChunk): void {
  toast(translate('auto.runtime.openShellAccess.toastTitle', 'OpenShell access request'), {
    id: `openshell-access-${rule.chunkId}`,
    duration: Infinity,
    description: translate(
      'auto.runtime.openShellAccess.toastDescription',
      '{{binaries}} wants {{endpoints}} in {{workspace}}.',
      {
        binaries: rule.binaries || rule.rule,
        endpoints: rule.endpoints,
        workspace: request.workspaceName ?? request.sandboxName
      }
    ),
    // Flagged rules go to review only; approving from a toast would skip their findings.
    ...(rule.findings.length === 0
      ? {
          action: {
            label: translate('auto.runtime.openShellAccess.approve', 'Approve'),
            onClick: () => void decideOpenShellAccessRequest(request, rule, 'approve')
          }
        }
      : {}),
    cancel: {
      label: translate('auto.runtime.openShellAccess.review', 'Review'),
      onClick: openOpenShellSettings
    }
  })
}

/** Toasts each new OpenShell access request once, while the OpenShell setting is on. */
export function registerOpenShellAccessRequestNotifier(unsubs: (() => void)[]): void {
  const api = window.api?.ephemeralVm
  if (!openShellAvailable() || !api?.listOpenShellAccessRequests) {
    return
  }
  // Open toasts by request id, with the sandbox each came from.
  const shown = new Map<string, string>()
  const stopWatching = watchOpenShellAccessRequests({
    onList: (list) => {
      const pending = new Set<string>()
      for (const request of list.requests) {
        for (const rule of request.rules) {
          pending.add(rule.chunkId)
          if (!notified.has(rule.chunkId)) {
            notified.add(rule.chunkId)
            shown.set(rule.chunkId, request.sandboxName)
            showAccessRequestToast(request, rule)
          }
        }
      }
      // Drop toasts for requests that were decided elsewhere or whose sandbox is gone; keep those
      // whose sandbox could not be read this time.
      const unreadable = new Set(list.errors.map((entry) => entry.sandboxName))
      for (const [chunkId, sandboxName] of shown) {
        if (!pending.has(chunkId) && !unreadable.has(sandboxName)) {
          shown.delete(chunkId)
          toast.dismiss(`openshell-access-${chunkId}`)
        }
      }
    },
    isEnabled: () => useAppStore.getState().settings?.openShell?.enabled === true
  })
  // Toasts never time out, so they go with the setting; re-enabling notifies still-pending requests.
  const dismissAll = (): void => {
    for (const chunkId of shown.keys()) {
      toast.dismiss(`openshell-access-${chunkId}`)
    }
    shown.clear()
    notified.clear()
  }
  let enabled = useAppStore.getState().settings?.openShell?.enabled === true
  unsubs.push(
    subscribeAppStoreKeys(['settings'], () => {
      const next = useAppStore.getState().settings?.openShell?.enabled === true
      if (next !== enabled) {
        enabled = next
        if (!next) {
          dismissAll()
        }
        refreshOpenShellAccessRequests()
      }
    })
  )
  unsubs.push(stopWatching, dismissAll)
}
