import type React from 'react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import {
  SettingsRow,
  SettingsSwitchRow
} from '@/components/settings/form-controls/SettingsFormControls'
import { SettingsGroup } from '@/components/settings/section-layout/SettingsGroup'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
import type { QuiboRunAgentsSwitch } from '../../../../shared/quibo/run-agents-switch'
import { getQuiboRunAgentsRpc, setQuiboRunAgentsRpc } from './quibo-run-agents-client'
import type { QuiboPipelineComputer } from './quibo-pipeline-computers'
import { formatComputerName } from './QuiboTopBar'

/** Pauses and resumes agents on the computer whose engine this is. The system confirms the owner. */
export function QuiboOrgRunAgents({
  org,
  entry
}: {
  org: QuiboOrgSummary
  entry: QuiboPipelineComputer
}): React.JSX.Element | null {
  const t = useTranslate()
  const { target } = entry.computer
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const online = entry.state === 'ready'
  /** Null while it is read. */
  const [saved, setSaved] = useState<QuiboRunAgentsSwitch | null>(null)
  const [confirming, setConfirming] = useState(false)
  /** Why the last change was not made. */
  const [problem, setProblem] = useState<string | null>(null)
  const [reads, setReads] = useState(0)
  const finishing = saved?.status === 'ready' && saved.finishing > 0

  const syncedAt = entry.snapshot?.syncedAt

  // Read again with every sync, so it also shows a change made elsewhere and the last agent leaving.
  useEffect(() => {
    if (!online) {
      return
    }
    let current = true
    void getQuiboRunAgentsRpc(
      environmentId ? { kind: 'environment', environmentId } : { kind: 'local' },
      org.name
    ).then((answer) => current && setSaved(answer))
    return () => {
      current = false
    }
  }, [environmentId, org.name, online, reads, syncedAt])

  const change = async (enabled: boolean): Promise<void> => {
    setConfirming(true)
    setProblem(null)
    const answer = await setQuiboRunAgentsRpc(org.name, enabled)
    setSaved(answer)
    setProblem((answer.status === 'ready' && answer.problem) || null)
    setConfirming(false)
  }

  // The rest of the page already says that the engine does not answer.
  if (!online && !saved) {
    return null
  }
  const computer = environmentId
    ? formatComputerName(entry.name)
    : t('quibo.shell.runAgents.thisComputer', 'this computer')
  const label = t('quibo.shell.runAgents.label', 'Run agents')

  const row = (): React.JSX.Element => {
    if (!saved) {
      return (
        <SettingsRow
          label={label}
          description={t('quibo.shell.runAgents.short', 'Agents take tickets on {{computer}}.', {
            computer
          })}
          control={<DelayedLoadingStatus label={t('quibo.shell.autoStart.loading', 'Reading…')} />}
        />
      )
    }
    if (saved.status === 'needs-update') {
      return (
        <SettingsRow
          label={label}
          description={
            saved.part === 'engine'
              ? t(
                  'quibo.shell.runAgents.engineNeedsUpdate',
                  'The Quibo Engine of {{organisation}} needs a newer version for this.',
                  { organisation: org.name }
                )
              : t(
                  'quibo.shell.autoStart.computerNeedsUpdate',
                  'Quibo on {{computer}} needs a newer version for this.',
                  { computer }
                )
          }
          control={null}
        />
      )
    }
    if (saved.status === 'unavailable') {
      return (
        <SettingsRow
          label={label}
          description={t('quibo.shell.autoStart.unread', 'Could not read this setting.')}
          note={saved.error ? <p className="text-xs text-muted-foreground">{saved.error}</p> : null}
          control={
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setSaved(null)
                setReads(reads + 1)
              }}
            >
              {t('quibo.shell.retry', 'Retry')}
            </Button>
          }
        />
      )
    }
    const note = confirming
      ? t('quibo.shell.runAgents.confirming', 'Confirm it in the system window…')
      : environmentId
        ? t('quibo.shell.runAgents.remote', 'Only Quibo on {{computer}} itself can change it.', {
            computer
          })
        : finishing
          ? t(
              'quibo.shell.runAgents.finishing',
              'Agents are still finishing their step. You can approve and turn this on again when they are done.'
            )
          : null
    return (
      <SettingsSwitchRow
        label={label}
        description={
          saved.enabled
            ? t(
                'quibo.shell.runAgents.on',
                'On: agents take launched tickets on {{computer}}. Approvals are not possible from this computer meanwhile; turn it off to approve here. Agents at work finish their step.',
                { computer }
              )
            : t(
                'quibo.shell.runAgents.off',
                'Off: no agent takes a ticket on {{computer}}. The system asks you to confirm each change.',
                { computer }
              )
        }
        checked={saved.enabled}
        disabled={confirming || finishing || environmentId !== null}
        onChange={(next) => void change(next)}
        note={
          note ? (
            <p role="status" className="text-xs text-muted-foreground">
              {note}
            </p>
          ) : null
        }
      />
    )
  }

  return (
    <div className="space-y-2" data-testid="quibo-run-agents" aria-busy={confirming || undefined}>
      <SettingsGroup title={t('quibo.shell.runAgents.group', 'Agents')}>{row()}</SettingsGroup>
      {problem ? (
        <p role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      ) : null}
    </div>
  )
}
