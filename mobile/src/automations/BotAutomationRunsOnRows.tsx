// Runs on, under Runs: the desktop sidebar's fleet choice for an agent's automation.
import {
  AUTOMATION_RUNS_ON_MAX_RETRIES,
  runsOnChoiceOf,
  type AutomationRunsOn
} from '../../../src/shared/automations/automation-runs-on'
import { ListGroup, SectionHeader } from '../components/list/ListGroup'
import { runsOnLabel, runsOnValue, useRunsOnChoices } from '../fleet/mobile-runs-on'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { PresentAutomationSheet } from './AutomationSheets'
import { ChoiceRow } from './BotAutomationTargetRows'

const HERE = 'here'

/** Hidden while the desktop's fleet is off or unread. */
export function BotAutomationRunsOnRows(props: {
  client: RpcClient | null
  value: AutomationRunsOn | null
  /** Its agent's own choice, which it follows when it names none. */
  botRunsOn: AutomationRunsOn | null
  /** A run that continues a chat runs where that chat is. */
  inChat: boolean
  present: PresentAutomationSheet
  disabled: boolean
  onChange: (next: AutomationRunsOn | null) => void
}) {
  const t = useMobileTranslation()
  const offered = useRunsOnChoices(props.client)
  if (!offered) {
    return null
  }
  const current = runsOnChoiceOf(offered, props.value)
  const listed = offered.some((choice) => choice.on === current.on)
  const choices = listed ? offered : [...offered, current]
  const retries = props.value?.retries ?? 0
  const subtitle = props.inChat
    ? t('fleet.runsOn.inChat', 'Runs in its chat, on this computer.')
    : !current.on && props.botRunsOn
      ? t('fleet.runsOn.followsBot', 'Follows its agent: {{place}}', {
          place: runsOnValue(offered, props.botRunsOn, t)
        })
      : undefined
  return (
    <>
      <SectionHeader title={t('fleet.runsOn.title', 'Runs on')} />
      <ListGroup>
        <ChoiceRow
          title={runsOnLabel(current, t)}
          subtitle={subtitle}
          sheetTitle={t('fleet.runsOn.title', 'Runs on')}
          value={current.on ?? HERE}
          options={choices.map((choice) => ({
            value: choice.on ?? HERE,
            label: runsOnLabel(choice, t)
          }))}
          present={props.present}
          disabled={props.disabled || props.inChat}
          onSelect={(id) =>
            props.onChange(id === HERE ? null : { on: id, ...(retries > 0 ? { retries } : {}) })
          }
        />
        {current.on && !props.inChat ? (
          <ChoiceRow
            title={t('fleet.runsOn.lostTitle', 'If the worker is lost')}
            subtitle={
              retries > 0
                ? t('fleet.runsOn.placeAgain', 'Place again ×{{times}}', { times: retries })
                : t('fleet.runsOn.failRun', 'Fail the run')
            }
            sheetTitle={t('fleet.runsOn.lostTitle', 'If the worker is lost')}
            value={String(retries)}
            options={Array.from({ length: AUTOMATION_RUNS_ON_MAX_RETRIES + 1 }, (_, times) => ({
              value: String(times),
              label:
                times === 0
                  ? t('fleet.runsOn.failRun', 'Fail the run')
                  : t('fleet.runsOn.placeAgain', 'Place again ×{{times}}', { times })
            }))}
            present={props.present}
            disabled={props.disabled}
            onSelect={(id) => {
              const times = Number(id)
              props.onChange({ on: current.on!, ...(times > 0 ? { retries: times } : {}) })
            }}
          />
        ) : null}
      </ListGroup>
    </>
  )
}
