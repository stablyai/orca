// "Runs on" for a bot or an automation, as the desktop's: this computer, a fleet host, any VM, a pool
// or any worker, read from the paired desktop's fleet; a desktop without the fleet hides it.
import { useEffect, useState, type ReactNode } from 'react'
import * as z from 'zod'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'
import {
  AUTOMATION_RUNS_ON_MAX_RETRIES,
  runsOnChoiceOf,
  type AutomationRunsOn,
  type RunsOnChoice
} from '../../../src/shared/automations/automation-runs-on'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { ChoiceRows } from '../host-screen/workspace-options/workspace-option-rows'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SectionHeader } from '../components/list/ListGroup'
import { SettingsNote } from '../settings/settings-screen-frame'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

type Translate = ReturnType<typeof useMobileTranslation>

const HERE = 'here'

// The bot and automation editors' "Runs on" choices; fleetOn false hides the row.
const runsOnChoicesRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.runs-on-choices',
    method: 'orchestration.runsOnChoices',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'runs-on-choices',
      z.object({
        fleetOn: z.boolean(),
        choices: z.array(
          z.object({
            kind: z.enum(['here', 'host', 'servers', 'pool', 'any']),
            on: z.string().nullable(),
            name: z.string().optional()
          })
        )
      })
    )
  })
)

/** The places a run can go, or null while unread and when the desktop has no fleet. */
export function useRunsOnChoices(client: RpcClient | null): RunsOnChoice[] | null {
  const [choices, setChoices] = useState<RunsOnChoice[] | null>(null)
  useEffect(() => {
    if (!client) {
      return
    }
    let live = true
    runsOnChoicesRead.request(client, {}).then(
      (reply) => {
        if (!live) {
          return
        }
        try {
          const read = runsOnChoicesRead.interpret(reply)
          setChoices(read.fleetOn ? read.choices : null)
        } catch {
          setChoices(null)
        }
      },
      // An older desktop: no fleet to choose from.
      () => live && setChoices(null)
    )
    return () => {
      live = false
    }
  }, [client])
  return choices
}

export function runsOnLabel(choice: RunsOnChoice, t: Translate): string {
  switch (choice.kind) {
    case 'here':
      return t('fleet.runsOn.here', 'This computer')
    case 'host':
      return choice.missing
        ? t('fleet.runsOn.hostMissing', '{{name}} (unavailable)', {
            name: choice.name ?? choice.on ?? ''
          })
        : (choice.name ?? choice.on ?? '')
    case 'servers':
      return t('fleet.runsOn.servers', 'Any VM')
    case 'pool':
      return choice.missing
        ? t('fleet.runsOn.poolMissing', 'Pool {{name}} (unavailable)', { name: choice.name ?? '' })
        : t('fleet.runsOn.pool', 'Pool {{name}}', { name: choice.name ?? '' })
    case 'any':
      return t('fleet.runsOn.any', 'Any fleet worker')
  }
}

/** What the row reads: its place, and how often a lost worker's run is placed again. */
export function runsOnValue(
  choices: readonly RunsOnChoice[],
  runsOn: AutomationRunsOn | null | undefined,
  t: Translate
): string {
  const place = runsOnLabel(runsOnChoiceOf(choices, runsOn), t)
  const retries = runsOn?.retries ?? 0
  return retries > 0 && runsOn?.on
    ? `${place} · ${t('fleet.runsOn.retriesShort', '×{{times}}', { times: retries })}`
    : place
}

/** The pick-one page: where it runs, then what a lost worker does to the run. */
export function MobileRunsOnPage(props: {
  title: string
  choices: readonly RunsOnChoice[]
  value: AutomationRunsOn | null
  hereDetail?: string
  disabled: boolean
  banner?: ReactNode
  onBack: { label: string; onPress: () => void }
  onPick: (next: AutomationRunsOn | null) => void
}) {
  const t = useMobileTranslation()
  const current = runsOnChoiceOf(props.choices, props.value)
  const listed = props.choices.some((choice) => choice.on === current.on)
  const choices = listed ? props.choices : [...props.choices, current]
  const retries = props.value?.retries ?? 0
  return (
    <>
      <SheetHeader title={props.title} onBack={props.onBack} />
      {props.banner}
      <ChoiceRows
        choices={choices.map((choice) => ({
          id: choice.on ?? HERE,
          label: runsOnLabel(choice, t),
          description: choice.kind === 'here' ? props.hereDetail : undefined
        }))}
        selected={current.on ?? HERE}
        disabled={props.disabled}
        onSelect={(id) =>
          props.onPick(id === HERE ? null : { on: id, ...(retries > 0 ? { retries } : {}) })
        }
      />
      {current.on ? (
        <>
          <SectionHeader title={t('fleet.runsOn.lostTitle', 'If the worker is lost')} />
          <ChoiceRows
            choices={Array.from({ length: AUTOMATION_RUNS_ON_MAX_RETRIES + 1 }, (_, times) => ({
              id: String(times),
              label:
                times === 0
                  ? t('fleet.runsOn.failRun', 'Fail the run')
                  : t('fleet.runsOn.placeAgain', 'Place again ×{{times}}', { times })
            }))}
            selected={String(retries)}
            disabled={props.disabled}
            onSelect={(id) => {
              const times = Number(id)
              props.onPick({ on: current.on!, ...(times > 0 ? { retries: times } : {}) })
            }}
          />
        </>
      ) : null}
      {current.missing ? (
        <SettingsNote>
          {t(
            'fleet.runsOn.missingHint',
            '{{name}} isn’t in the fleet now, so runs can’t start there. Pick another place.',
            { name: runsOnLabel({ ...current, missing: undefined }, t) }
          )}
        </SettingsNote>
      ) : null}
      <SettingsNote>
        {t(
          'fleet.runsOn.detail',
          'Runs on a fleet worker take its logins from the credential gateway. History stays on this computer.'
        )}
      </SettingsNote>
    </>
  )
}
