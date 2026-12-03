import { useEffect, useRef, useState } from 'react'
import type { OpenShellAccessRequestList } from '../../../../../../shared/remote-runtime/openshell/openshell-access-requests'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Label } from '../../../ui/label'
import {
  createOpenShellAccessRequestPoller,
  type OpenShellAccessRequestPoller
} from '@/runtime/ephemeral-vm/openshell-access-request-poller'
import { decideOpenShellAccessRequest } from '@/runtime/ephemeral-vm/openshell-access-request-notifier'

// Module level: React Compiler does not support try/finally inside a component.
async function decideThenSettle(
  runtimeId: string,
  chunkId: string,
  decision: 'approve' | 'reject',
  settle: () => void
): Promise<void> {
  try {
    await decideOpenShellAccessRequest({ runtimeId }, { chunkId }, decision)
  } finally {
    settle()
  }
}

/** Pending network rules OpenShell drafted for blocked connections in Orca's running sandboxes. */
export function OpenShellAccessRequests(): React.JSX.Element {
  const t = useTranslate()
  const [list, setList] = useState<OpenShellAccessRequestList | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [readError, setReadError] = useState<string | null>(null)
  const pollerRef = useRef<OpenShellAccessRequestPoller | null>(null)

  // Owned by the effect: a stopped poller never restarts, so a remount needs a fresh one.
  useEffect(() => {
    const poller = createOpenShellAccessRequestPoller(
      (next) => {
        setList(next)
        setReadError(null)
      },
      () => true,
      setReadError
    )
    pollerRef.current = poller
    poller.refresh()
    const unsubscribe = window.api.ephemeralVm.onRuntimesChanged?.(poller.refresh)
    return () => {
      unsubscribe?.()
      poller.stop()
      pollerRef.current = null
    }
  }, [])

  const decide = (runtimeId: string, chunkId: string, decision: 'approve' | 'reject'): void => {
    setBusy(chunkId)
    void decideThenSettle(runtimeId, chunkId, decision, () => {
      setBusy(null)
      pollerRef.current?.refresh()
    })
  }

  const requests = list?.requests ?? []
  return (
    <div className="grid gap-2">
      <Label>
        {t('auto.components.settings.openShell.accessRequestsTitle', 'Access requests')}
      </Label>
      {readError ? (
        <p className="text-xs text-destructive">
          {t(
            'auto.components.settings.openShell.accessRequestsReadFailed',
            'Could not read access requests: {{error}}',
            { error: readError }
          )}
        </p>
      ) : null}
      {list === null && !readError ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.openShell.accessRequestsLoading',
            'Reading access requests…'
          )}
        </p>
      ) : null}
      {list !== null && requests.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {list?.hasSandboxes
            ? t(
                'auto.components.settings.openShell.accessRequestsEmpty',
                'No pending requests. When a sandbox blocks a connection, OpenShell drafts a rule for it here.'
              )
            : t(
                'auto.components.settings.openShell.accessRequestsNoSandboxes',
                'No OpenShell sandbox is running.'
              )}
        </p>
      ) : null}
      {requests.flatMap((request) =>
        request.rules.map((rule) => (
          <div
            key={rule.chunkId}
            className="flex items-start justify-between gap-4 rounded-md border border-border px-3 py-2"
          >
            <div className="min-w-0 space-y-0.5">
              <p className="truncate text-sm">{rule.endpoints}</p>
              <p className="truncate text-xs text-muted-foreground">
                {rule.binaries} · {request.workspaceName ?? request.sandboxName}
              </p>
              {rule.findings.map((finding) => (
                <p key={finding} className="text-xs text-destructive">
                  {finding}
                </p>
              ))}
            </div>
            <div className="flex shrink-0 gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy !== null}
                onClick={() => decide(request.runtimeId, rule.chunkId, 'reject')}
              >
                {t('auto.components.settings.openShell.reject', 'Reject')}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={busy !== null}
                onClick={() => decide(request.runtimeId, rule.chunkId, 'approve')}
              >
                {t('auto.components.settings.openShell.approve', 'Approve')}
              </Button>
            </div>
          </div>
        ))
      )}
      {(list?.errors ?? []).map((entry) => (
        <p key={entry.sandboxName} className="text-xs text-destructive">
          {entry.sandboxName}: {entry.error}
        </p>
      ))}
    </div>
  )
}
