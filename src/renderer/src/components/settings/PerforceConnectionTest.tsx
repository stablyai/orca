import { useState } from 'react'
import { Button } from '../ui/button'
import { useAppStore } from '../../store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useActiveWorktree } from '@/store/workspaces/selection/use-selected-worktree'
import { useTranslate } from '@/i18n/use-translate'
import {
  perforceWorkspaceKey,
  runPerforceOperation,
  type PerforceWorkspaceTarget
} from '../../runtime/runtime-perforce-client'
import {
  usePerforceRepoConnectionId,
  usePerforceWorkspaceTarget
} from '@/lib/perforce-workspace-target'
import {
  normalizePerforceSettings,
  type PerforceSettings
} from '../../../../shared/perforce/perforce-settings'
import { perforceSettingsWritesSettled } from './use-perforce-settings-update'

/** Which workspace and settings a result was tested with; a result shows only while both still hold. */
function testedKey(target: PerforceWorkspaceTarget, perforce: PerforceSettings): string {
  return `${perforceWorkspaceKey(target)}|${JSON.stringify(perforce)}`
}

export function PerforceConnectionTest(): React.JSX.Element {
  const t = useTranslate()
  const worktree = useActiveWorktree()
  const connectionId = usePerforceRepoConnectionId(worktree)
  const target = usePerforceWorkspaceTarget(
    worktree?.id,
    worktree?.path,
    connectionId,
    worktree?.hostId
  )
  const stored = useAppStoreKey('settings', (settings) => settings?.perforce)
  const [pending, setPending] = useState(false)
  const [outcome, setOutcome] = useState<{ key: string; failed: boolean; text: string } | null>(
    null
  )
  const shown =
    target && outcome?.key === testedKey(target, normalizePerforceSettings(stored)) ? outcome : null

  const run = async (): Promise<void> => {
    if (!target) {
      return
    }
    setPending(true)
    // Why: leaving a field to click here starts its save; test the server it saves, not the old one.
    const requested = await perforceSettingsWritesSettled()
    const saved = normalizePerforceSettings(useAppStore.getState().settings?.perforce)
    const perforce = requested ?? saved
    const key = testedKey(target, perforce)
    if (requested && JSON.stringify(requested) !== JSON.stringify(saved)) {
      const text = t(
        'perforce.settings.test-connection.unsaved',
        'The Perforce settings could not be saved, so the connection was not tested.'
      )
      setOutcome({ key, failed: true, text })
    } else {
      const tested = target.settings
        ? { ...target, settings: { ...target.settings, perforce } }
        : target
      setOutcome({ key, ...(await testPerforceConnection(tested)) })
    }
    setPending(false)
  }

  return (
    <div className="flex max-w-md flex-col items-end gap-1">
      <Button size="sm" variant="outline" disabled={!target || pending} onClick={() => void run()}>
        {t('perforce.settings.test-connection.button', 'Test connection')}
      </Button>
      <p className={shown?.failed ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
        {target
          ? (shown?.text ?? '')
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
    const outcome = await runPerforceOperation(target, 'info', {}, { wake: true })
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
