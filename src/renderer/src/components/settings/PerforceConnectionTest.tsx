import { useState } from 'react'
import { Button } from '../ui/button'
import { useAppStore } from '../../store'
import { useTranslate } from '@/i18n/use-translate'
import {
  runPerforceOperation,
  type PerforceWorkspaceTarget
} from '../../runtime/runtime-perforce-client'
import {
  usePerforceRepoConnectionId,
  usePerforceWorkspaceTarget
} from '@/lib/perforce-workspace-target'

export function PerforceConnectionTest(): React.JSX.Element {
  const t = useTranslate()
  const worktree = useAppStore((s) =>
    s.activeWorktreeId ? (s.getKnownWorktreeById(s.activeWorktreeId) ?? null) : null
  )
  const connectionId = usePerforceRepoConnectionId(worktree)
  const target = usePerforceWorkspaceTarget(
    worktree?.id,
    worktree?.path,
    connectionId,
    worktree?.hostId
  )
  const [pending, setPending] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  const run = async (): Promise<void> => {
    if (!target) {
      return
    }
    setPending(true)
    const outcome = await testPerforceConnection(target)
    setFailed(outcome.failed)
    setResult(outcome.text)
    setPending(false)
  }

  return (
    <div className="flex max-w-md flex-col items-end gap-1">
      <Button size="sm" variant="outline" disabled={!target || pending} onClick={() => void run()}>
        {t('perforce.settings.test-connection.button', 'Test connection')}
      </Button>
      <p className={failed ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
        {target
          ? (result ?? '')
          : t(
              'perforce.settings.test-connection.noWorkspace',
              'Open a workspace to test its connection.'
            )}
      </p>
    </div>
  )
}

/** The server, user, client and root `p4 info` reports, or why it failed; never throws. */
async function testPerforceConnection(
  target: PerforceWorkspaceTarget
): Promise<{ failed: boolean; text: string }> {
  try {
    const outcome = await runPerforceOperation(target, 'info', {})
    return outcome.success
      ? {
          failed: false,
          text: [
            `Server ${outcome.info.port || '—'}`,
            `User ${outcome.info.user || '—'}`,
            `Client ${outcome.info.client || '—'}`,
            `Root ${outcome.info.root || '—'}`
          ].join(' · ')
        }
      : { failed: true, text: outcome.error }
  } catch (error) {
    return { failed: true, text: error instanceof Error ? error.message : String(error) }
  }
}
