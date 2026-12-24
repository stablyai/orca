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
import { QuiboRunAgentsPasswordDialog } from './QuiboRunAgentsPasswordDialog'
import { formatComputerName } from './QuiboTopBar'

/** Pauses and resumes agents on the computer whose engine this is. Its user confirms with their password. */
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
  /** The change that waits for the password. */
  const [asked, setAsked] = useState<boolean | null>(null)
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

  /** Answers why nothing changed; null when it did, or when the row says why it cannot. */
  const change = async (enabled: boolean, password: string): Promise<string | null> => {
    const answer = await setQuiboRunAgentsRpc(org.name, enabled, password)
    setSaved(answer)
    return (answer.status === 'ready' && answer.problem) || null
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
    const note = environmentId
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
                'Off: no agent takes a ticket on {{computer}}. Each change asks for the password of its user.',
                { computer }
              )
        }
        checked={saved.enabled}
        disabled={asked !== null || finishing || environmentId !== null}
        onChange={setAsked}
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
    <div className="space-y-2" data-testid="quibo-run-agents">
      <SettingsGroup title={t('quibo.shell.runAgents.group', 'Agents')}>{row()}</SettingsGroup>
      {asked === null ? null : (
        <QuiboRunAgentsPasswordDialog
          orgName={org.name}
          enable={asked}
          onConfirm={(password) => change(asked, password)}
          onClose={() => setAsked(null)}
        />
      )}
    </div>
  )
}
