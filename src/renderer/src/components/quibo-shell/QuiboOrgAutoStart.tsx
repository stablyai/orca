import type React from 'react'
import { Button } from '@/components/ui/button'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import {
  SettingsRow,
  SettingsSwitchRow
} from '@/components/settings/form-controls/SettingsFormControls'
import { SettingsGroup } from '@/components/settings/section-layout/SettingsGroup'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
import { formatComputerName } from './QuiboTopBar'
import type { QuiboPipelineComputer } from './quibo-pipeline-computers'
import { useQuiboAutoStart } from './use-quibo-auto-start'

const MANAGERS = new Set(['owner', 'admin'])

/** The organisation's Auto-start switch; it only ever shows what the engine has saved. */
export function QuiboOrgAutoStart({
  org,
  entry
}: {
  org: QuiboOrgSummary
  entry: QuiboPipelineComputer
}): React.JSX.Element {
  const t = useTranslate()
  const online = entry.state === 'ready'
  const { saved, saving, problem, change, reload } = useQuiboAutoStart(
    entry.computer.target,
    org.name,
    online
  )
  const label = t('quibo.shell.autoStart.label', 'Auto-start')
  const actorRole = entry.snapshot?.actorRole ?? null
  const actorKind = entry.snapshot?.actorKind ?? null
  const mayChange =
    actorRole !== null &&
    MANAGERS.has(actorRole) &&
    (actorKind === 'person' || actorKind === 'engine')

  const row = (): React.JSX.Element => {
    if (!online && entry.state !== 'loading') {
      return (
        <SettingsRow
          label={label}
          description={t(
            'quibo.shell.autoStart.offline',
            'Not known: the engine of this organisation does not answer.'
          )}
          control={null}
        />
      )
    }
    if (!saved) {
      return (
        <SettingsRow
          label={label}
          description={t(
            'quibo.shell.autoStart.short',
            'Agents start by themselves on all new tickets.'
          )}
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
                  'quibo.shell.autoStart.engineNeedsUpdate',
                  'The Quibo Engine of {{organisation}} needs a newer version for this. Until then, an agent may start on a new ticket right away.',
                  { organisation: org.name }
                )
              : t(
                  'quibo.shell.autoStart.computerNeedsUpdate',
                  'Quibo on {{computer}} needs a newer version for this.',
                  { computer: formatComputerName(entry.name) }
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
            <Button variant="outline" size="sm" onClick={reload}>
              {t('quibo.shell.retry', 'Retry')}
            </Button>
          }
        />
      )
    }
    return (
      <SettingsSwitchRow
        label={label}
        description={
          saved.enabled
            ? t(
                'quibo.shell.autoStart.on',
                'On: agents start by themselves on all new tickets, wherever they were created, on computers with Run agents on. Tickets already waiting for Launch keep waiting.'
              )
            : t(
                'quibo.shell.autoStart.off',
                'Off: every new ticket, wherever it was created, waits until it is launched. Turning this on affects new tickets only; those already waiting keep waiting for Launch.'
              )
        }
        checked={saved.enabled}
        disabled={!mayChange || saving}
        onChange={(next) => void change(next)}
        note={
          mayChange ? null : (
            <p className="text-xs text-muted-foreground">
              {t(
                'quibo.shell.autoStart.viewer',
                'Only an owner or admin of this organisation can change it.'
              )}
            </p>
          )
        }
      />
    )
  }

  return (
    <div className="space-y-2" data-testid="quibo-auto-start" aria-busy={saving || undefined}>
      <SettingsGroup title={t('quibo.shell.autoStart.group', 'New tickets')}>{row()}</SettingsGroup>
      {problem !== null ? (
        <p role="alert" className="text-xs text-destructive">
          {t('quibo.shell.autoStart.notConfirmed', 'The change was not confirmed.')} {problem}
        </p>
      ) : null}
    </div>
  )
}
