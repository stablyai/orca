import { useEffect, useState } from 'react'
import { KeyRound, ShieldCheck, Terminal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import {
  parseApprovalDetail,
  type AgentSecretApprovalRequest
} from '../../../../../shared/agent-secrets/agent-secret-approval-types'
import { SettingsBadge } from '../form-controls/SettingsFormControls'

export function AgentSecretApprovalDialog(): React.JSX.Element | null {
  const [queue, setQueue] = useState<AgentSecretApprovalRequest[]>([])
  const [submittingId, setSubmittingId] = useState<string | null>(null)

  useEffect(() => {
    const api = window.api?.cliVault
    if (!api) {
      return
    }
    let mounted = true
    void api.listPendingApprovals?.().then((items) => {
      if (mounted && Array.isArray(items) && items.length > 0) {
        setQueue((prev) => {
          const seen = new Set(prev.map((item) => item.id))
          return [...prev, ...items.filter((item) => !seen.has(item.id))]
        })
      }
    })
    const offRequest = api.onSecretApprovalRequest?.((request) => {
      setQueue((prev) => (prev.some((item) => item.id === request.id) ? prev : [...prev, request]))
    })
    const offResolved = api.onSecretApprovalResolved?.(({ id }) => {
      setQueue((prev) => prev.filter((item) => item.id !== id))
      setSubmittingId((cur) => (cur === id ? null : cur))
    })
    return () => {
      mounted = false
      offRequest?.()
      offResolved?.()
    }
  }, [])

  const current = queue[0]
  if (!current) {
    return null
  }

  const parsed = parseApprovalDetail(current.detail)
  const isBusy = submittingId === current.id

  const handleRespond = async (allowed: boolean): Promise<void> => {
    if (isBusy || !window.api?.cliVault?.respondApproval) {
      return
    }
    setSubmittingId(current.id)
    try {
      const ok = await window.api.cliVault.respondApproval({ id: current.id, allowed })
      if (ok) {
        setQueue((prev) => prev.filter((item) => item.id !== current.id))
      }
    } catch {
      // Keep the approval visible so the user can retry.
    } finally {
      setSubmittingId(null)
    }
  }

  return (
    <Dialog open onOpenChange={() => undefined}>
      <DialogContent
        surface="security"
        showCloseButton={false}
        className="sm:max-w-lg"
        onEscapeKeyDown={(event) => {
          event.preventDefault()
          void handleRespond(false)
        }}
        onPointerDownOutside={(event) => {
          // Keep the security prompt visible until the user explicitly chooses Deny or Allow.
          event.preventDefault()
        }}
      >
        <DialogHeader>
          <div className="flex items-center justify-between gap-2">
            <DialogTitle className="flex items-center gap-2 text-sm">
              <ShieldCheck className="size-4 shrink-0 text-status-success" />
              <span>{current.title}</span>
            </DialogTitle>
            {queue.length > 1 ? (
              <SettingsBadge tone="muted">1 of {queue.length}</SettingsBadge>
            ) : null}
          </div>
          <DialogDescription className="text-xs text-muted-foreground">
            {current.message}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 text-xs">
          {parsed.scope || parsed.profile ? (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-border/60 bg-muted/20 px-3 py-2">
              <span className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">
                {parsed.profile ? 'Profile' : 'Scope'}
              </span>
              <span className="font-mono text-xs text-foreground">
                {parsed.profile ?? parsed.scope}
              </span>
            </div>
          ) : null}

          {parsed.secrets.length > 0 ? (
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 text-2xs font-medium uppercase tracking-wide text-muted-foreground">
                <KeyRound className="size-3" />
                <span>Sealed secrets ({parsed.secrets.length})</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {parsed.secrets.map((name) => (
                  <span
                    key={name}
                    className="rounded border border-border/60 bg-background/80 px-2 py-0.5 font-mono text-2xs text-foreground"
                  >
                    {name}
                  </span>
                ))}
              </div>
            </div>
          ) : null}

          {parsed.command ? (
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 text-2xs font-medium uppercase tracking-wide text-muted-foreground">
                <Terminal className="size-3" />
                <span>Command</span>
              </div>
              <pre className="scrollbar-sleek max-h-44 overflow-auto rounded-md border border-border/60 bg-background/90 p-2.5 font-mono text-2xs leading-relaxed whitespace-pre-wrap break-words text-foreground">
                {parsed.command}
              </pre>
            </div>
          ) : null}

          {parsed.notes.length > 0 ? (
            <div className="space-y-1 rounded-md border border-border/50 bg-card/40 px-3 py-2 text-2xs text-muted-foreground">
              {parsed.notes.map((note, idx) => (
                <p key={idx}>{note}</p>
              ))}
            </div>
          ) : null}
        </div>

        <DialogFooter className="gap-2 pt-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isBusy}
            onClick={() => void handleRespond(false)}
          >
            {current.denyLabel}
          </Button>
          <Button
            type="button"
            variant="default"
            size="sm"
            disabled={isBusy}
            onClick={() => void handleRespond(true)}
          >
            {current.allowLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
