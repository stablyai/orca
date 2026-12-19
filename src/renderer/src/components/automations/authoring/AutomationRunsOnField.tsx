import {
  AUTOMATION_RUNS_ON_MAX_RETRIES,
  runsOnChoiceOf,
  type AutomationRunsOn,
  type RunsOnChoice
} from '../../../../../shared/automations/automation-runs-on'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { AUTOMATION_EDITOR_SECTION_LABEL_CLASS, Field } from '../automation-page-parts'
import { useTranslate } from '@/i18n/use-translate'
import type { AutomationDraft } from './AutomationEditorDialog'
import { useRunsOnChoices } from './use-runs-on-choices'

const HERE = 'here'
const RETRY_CHOICES = Array.from({ length: AUTOMATION_RUNS_ON_MAX_RETRIES + 1 }, (_, n) => n)

type Translate = ReturnType<typeof useTranslate>

export function runsOnChoiceLabel(choice: RunsOnChoice, t: Translate): string {
  switch (choice.kind) {
    case 'here':
      return t('auto.components.automations.runsOn.here', 'This computer')
    case 'host':
      return choice.missing
        ? t('auto.components.automations.runsOn.hostMissing', '{{name}} (unavailable)', {
            name: choice.name ?? choice.on ?? ''
          })
        : (choice.name ?? choice.on ?? '')
    case 'servers':
      return t('auto.components.automations.runsOn.servers', 'Any VM')
    case 'pool':
      return choice.missing
        ? t('auto.components.automations.runsOn.poolMissing', 'Pool {{name}} (unavailable)', {
            name: choice.name ?? ''
          })
        : t('auto.components.automations.runsOn.pool', 'Pool {{name}}', {
            name: choice.name ?? ''
          })
    case 'any':
      return t('auto.components.automations.runsOn.any', 'Any fleet worker')
  }
}

/** Why a saved host or pool no longer works: runs can't be placed there until another is picked. */
export function runsOnMissingHint(choice: RunsOnChoice, t: Translate): string {
  return t(
    'auto.components.automations.runsOn.missingHint',
    '{{name}} isn’t in the fleet now, so runs can’t start there. Pick another place.',
    { name: runsOnChoiceLabel({ ...choice, missing: undefined }, t) }
  )
}

type AutomationRunsOnFieldProps = {
  value: AutomationRunsOn | null
  choices: readonly RunsOnChoice[]
  onChange: (next: AutomationRunsOn | null) => void
  pickerTriggerClassName: string
  /** Why the choice does not apply now (a bot run that continues a chat runs with that chat). */
  disabledReason?: string
  /** What "This computer" means here: a bot automation without its own choice follows its bot's. */
  hereHint?: string
}

/** Where runs go with the worker fleet on: this computer, a fleet host, any VM, a pool or any. */
export function AutomationRunsOnField({
  value,
  choices,
  onChange,
  pickerTriggerClassName,
  disabledReason,
  hereHint
}: AutomationRunsOnFieldProps): React.JSX.Element {
  const t = useTranslate()
  const current = runsOnChoiceOf(choices, value)
  // A saved host or selector no host offers now stays selectable rather than showing blank.
  const listed = choices.some((choice) => choice.on === current.on)
    ? choices
    : [...choices, current]
  const label = t('auto.components.automations.runsOn.fieldLabel', 'Runs on')
  const retriesLabel = t('auto.components.automations.runsOn.retriesLabel', 'If the worker is lost')
  const onFleet = current.on !== null
  return (
    <Field labelClassName={AUTOMATION_EDITOR_SECTION_LABEL_CLASS} label={label}>
      <div className="flex flex-col gap-2">
        <div className="flex gap-2">
          <Select
            value={current.on ?? HERE}
            disabled={disabledReason !== undefined}
            onValueChange={(on) =>
              onChange(
                on === HERE ? null : { on, ...(value?.retries ? { retries: value.retries } : {}) }
              )
            }
          >
            <SelectTrigger
              className={`min-w-0 flex-1 ${pickerTriggerClassName}`}
              aria-label={label}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" side="bottom" align="start" sideOffset={4}>
              {listed.map((choice) => (
                <SelectItem key={choice.on ?? HERE} value={choice.on ?? HERE}>
                  {runsOnChoiceLabel(choice, t)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {onFleet && disabledReason === undefined ? (
            <Select
              value={String(value?.retries ?? 0)}
              onValueChange={(retries) =>
                onChange({
                  on: current.on!,
                  ...(retries === '0' ? {} : { retries: Number(retries) })
                })
              }
            >
              <SelectTrigger className={`w-40 ${pickerTriggerClassName}`} aria-label={retriesLabel}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" side="bottom" align="end" sideOffset={4}>
                {RETRY_CHOICES.map((retries) => (
                  <SelectItem key={retries} value={String(retries)}>
                    {retries === 0
                      ? t('auto.components.automations.runsOn.failRun', 'Fail the run')
                      : t(
                          'auto.components.automations.runsOn.placeAgain',
                          'Place again ×{{times}}',
                          {
                            times: retries
                          }
                        )}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
        </div>
        <p className="text-xs text-muted-foreground">
          {disabledReason ??
            (current.missing ? runsOnMissingHint(current, t) : null) ??
            (onFleet
              ? t(
                  'auto.components.automations.runsOn.fleetHint',
                  'Each run is placed like a worker. Logins come through the credential gateway; history and output stay on this computer.'
                )
              : (hereHint ??
                t(
                  'auto.components.automations.runsOn.hereHint',
                  'Runs start on this computer, as without the fleet.'
                )))}
        </p>
      </div>
    </Field>
  )
}

/** The editor's "Runs on", shown only while the worker fleet is on. */
export function AutomationDraftRunsOnField({
  draft,
  pickerTriggerClassName,
  onDraftChange
}: {
  draft: AutomationDraft
  pickerTriggerClassName: string
  onDraftChange: (updater: (current: AutomationDraft) => AutomationDraft) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const choices = useRunsOnChoices()
  if (!choices) {
    return null
  }
  return (
    <div className="mb-4">
      <AutomationRunsOnField
        value={draft.runsOn ?? null}
        choices={choices}
        onChange={(runsOn) => onDraftChange((current) => ({ ...current, runsOn }))}
        pickerTriggerClassName={pickerTriggerClassName}
        disabledReason={
          draft.bot?.runsIn === 'chat'
            ? t(
                'auto.components.automations.runsOn.chatRunsHere',
                'Runs that continue a chat run on this computer, with that chat.'
              )
            : undefined
        }
        hereHint={
          draft.bot
            ? t(
                'auto.components.automations.runsOn.followsBot',
                'Without a choice here, runs follow the bot’s Runs on.'
              )
            : undefined
        }
      />
    </div>
  )
}
