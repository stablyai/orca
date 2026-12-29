import { ChevronDown, ChevronUp } from 'lucide-react'
import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { Button } from '../../ui/button'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { exclusion, type useConsentFleet } from './agent-cli-consent-fleet'
import type { AgentCliUpdateMode as Mode } from '../../../../../shared/updater/agent-cli-update-mode'

const modes: Mode[] = ['off', 'remind', 'auto']
type Props = { fleet: ReturnType<typeof useConsentFleet>; labels: Record<Mode, string> }
export function BulkCliConsent({ fleet, labels }: Props) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const { machines, batch, saving, retry, save, multiple, allRequested, readAll } = fleet
  const editable = machines.filter((m) => m.consent && !exclusion(m))
  const loading = machines.some((m) => !m.skip && m.consent === undefined)
  const veto = editable.find((m) => !m.consent?.canAuto)
  const reason = veto
    ? t('agentCliUpdate.veto', 'Auto-update unavailable on {{host}}', { host: veto.name })
    : undefined
  const label = t('agentCliUpdate.allMachines', 'All connected machines')
  const value = editable[0]?.consent?.effective
  const consensus =
    !loading && editable.every((m) => m.consent?.effective === value) ? (value ?? '') : ''
  const placeholder = loading
    ? allRequested
      ? t('agentCliUpdate.loading', 'Loading…')
      : t('agentCliUpdate.choose', 'Choose…')
    : !value
      ? t('agentCliUpdate.none', 'No editable machines')
      : t('agentCliUpdate.mixed', 'Mixed')
  const outcomes = {
    offline: t('agentCliUpdate.offline', 'Offline'),
    older: t('agentCliUpdate.outdated', 'Outdated'),
    managed: t('agentCliUpdate.managedStatus', 'Managed'),
    failed: t('agentCliUpdate.failedStatus', 'Failed'),
    unconfirmed: t('agentCliUpdate.unconfirmed', 'Unconfirmed'),
    saved: t('agentCliUpdate.saved', 'Saved'),
    unchanged: t('agentCliUpdate.unchanged', 'Unchanged')
  }
  const results =
    batch?.results ??
    machines.flatMap((machine) => {
      const outcome = exclusion(machine)
      return outcome ? [{ machine, outcome }] : []
    })
  const issue = results.find((r) => r.outcome === 'failed' || r.outcome === 'unconfirmed')
  const retryButton = issue && (
    <Button variant="link" size="inlineText" onClick={retry}>
      {t('agentCliUpdate.retry', 'Retry')}
    </Button>
  )
  if (!multiple) {
    return issue ? (
      <div role="alert" className="flex items-center gap-2 pb-2 text-xs text-muted-foreground">
        {outcomes[issue.outcome]}
        {retryButton}
      </div>
    ) : null
  }
  const counts = Map.groupBy(results, ({ outcome }) => outcomes[outcome])
  const summary = Array.from(counts, ([text, rows]) => `${rows.length}\u00a0${text}`).join(' · ')
  const Chevron = open ? ChevronUp : ChevronDown
  const listLabel = open
    ? t('agentCliUpdate.hideList', 'Hide list')
    : t('agentCliUpdate.showList', 'Show list')
  return (
    <>
      <SettingsRow
        className="@max-sm:[&>div:last-child]:w-full @max-sm:[&_button]:w-full"
        label={label}
        description={reason}
        control={
          <Select
            value={consensus}
            disabled={(!loading && !value) || saving}
            onOpenChange={(next) => next && readAll()}
            onValueChange={(next) => {
              const mode = modes.find((m) => m === next)
              if (mode) {
                save(mode)
              }
            }}
          >
            <SelectTrigger size="sm" aria-label={label} title={reason} aria-description={reason}>
              <SelectValue placeholder={placeholder} />
            </SelectTrigger>
            <SelectContent position="popper" align="end">
              {modes.map((m) => (
                <SelectItem
                  key={m}
                  value={m}
                  disabled={loading || !value || (m === 'auto' && !!veto)}
                  title={m === 'auto' ? reason : undefined}
                >
                  {labels[m]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />
      <div aria-live="polite" className="text-xs text-muted-foreground">
        {saving && batch
          ? t('agentCliUpdate.saving', 'Saving {{done}} of {{total}}…', {
              done: results.length,
              total: batch.total
            })
          : summary && (
              <>
                <div className="flex items-center gap-2 pb-2">
                  <span className="min-w-0 flex-1">{summary}</span>
                  {retryButton}
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-expanded={open}
                    aria-label={listLabel}
                    onClick={() => setOpen(!open)}
                  >
                    <Chevron />
                  </Button>
                </div>
                {open && (
                  <ul className="max-h-56 overflow-y-auto overscroll-contain scrollbar-sleek scrollbar-sleek-persistent pb-2">
                    {results.map(({ machine, outcome }) => (
                      <li key={machine.key} className="flex justify-between gap-3 py-1">
                        <span className="truncate text-foreground" title={machine.name}>
                          {machine.name}
                        </span>
                        <span className="max-w-1/2 shrink-0 text-right">{outcomes[outcome]}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
      </div>
    </>
  )
}
