// The Workers sheet's New worker, as the desktop dialog has it: what it should do, where it runs
// (any fleet host, this computer, a host by name, or a pool's new pod) and on which agent.
import { useMemo, useState } from 'react'
import { View } from 'react-native'
import type { WorkerStartPlaces } from '../../../../../../src/shared/orchestration/fleet-dashboard/worker-move-targets'
import {
  pickWorkerStartAgent,
  pickWorkerStartChoice,
  workerAgentLabel,
  workerStartChoices
} from '../../../../../../src/shared/orchestration/fleet-dashboard/worker-start-choices'
import { BottomDrawer } from '../../../../components/bottom-drawer/BottomDrawer'
import { SheetHeader } from '../../../../components/nav-bar/SheetHeader'
import { ListGroup } from '../../../../components/list/ListGroup'
import { ListRow } from '../../../../components/list/ListRow'
import { TextField } from '../../../../components/composer-input/TextField'
import { MobileAgentIcon } from '../../../../components/icons/MobileAgentIcon'
import { SettingsNote } from '../../../../settings/settings-screen-frame'
import { spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'

export type MobileNewWorkerStart = {
  spec: string
  /** The "Runs on" row's key, remembered for this chat. */
  place: string
  on: string | null
  pool: string | null
  agent: string | null
}

type Props = {
  visible: boolean
  /** undefined while they load; null when the computer could not say (then only here). */
  places: WorkerStartPlaces | null | undefined
  remembered: { place: string; agent: string | null } | null
  onCancel: () => void
  onStart: (start: MobileNewWorkerStart) => void
}

type Page = 'form' | 'place' | 'agent'

export function MobileNewWorkerSheet({ visible, places, remembered, onCancel, onStart }: Props) {
  const [page, setPage] = useState<Page>('form')
  const [opened, setOpened] = useState(visible)
  const [spec, setSpec] = useState('')
  const [placeKey, setPlaceKey] = useState<string | null>(null)
  const [agentPick, setAgentPick] = useState<string | null>(null)
  // Each opening starts on the form with an empty task and the remembered choice.
  if (visible !== opened) {
    setOpened(visible)
    if (visible) {
      setPage('form')
      setSpec('')
      setPlaceKey(null)
      setAgentPick(null)
    }
  }
  return (
    <BottomDrawer visible={visible} onClose={onCancel}>
      <MobileNewWorkerSheetContent
        page={page}
        setPage={setPage}
        spec={spec}
        setSpec={setSpec}
        placeKey={placeKey}
        setPlaceKey={setPlaceKey}
        agentPick={agentPick}
        setAgentPick={setAgentPick}
        places={places}
        remembered={remembered}
        onCancel={onCancel}
        onStart={onStart}
      />
    </BottomDrawer>
  )
}

function MobileNewWorkerSheetContent({
  page,
  setPage,
  spec,
  setSpec,
  placeKey,
  setPlaceKey,
  agentPick,
  setAgentPick,
  places,
  remembered,
  onCancel,
  onStart
}: Omit<Props, 'visible'> & {
  page: Page
  setPage: (page: Page) => void
  spec: string
  setSpec: (spec: string) => void
  placeKey: string | null
  setPlaceKey: (key: string) => void
  agentPick: string | null
  setAgentPick: (agent: string) => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const choices = useMemo(() => workerStartChoices(t, places ?? null), [t, places])
  const choice =
    choices.find((c) => c.key === placeKey && c.disabled === null) ??
    pickWorkerStartChoice(choices, remembered?.place)
  const agents = choice?.agents ?? null
  const agent = pickWorkerStartAgent(agents, agentPick ?? remembered?.agent)
  const back = { label: t('common.back', 'Back'), onPress: () => setPage('form') }
  if (page === 'place') {
    return (
      <>
        <SheetHeader
          title={t('components.native-chat.workerDock.startRunsOn', 'Runs on')}
          onBack={back}
        />
        <View style={styles.body}>
          <ListGroup>
            {choices.map((c) => (
              <ListRow
                key={c.key}
                title={c.label}
                {...(c.disabled || c.detail
                  ? { subtitle: [c.disabled, c.detail].filter(Boolean).join(' · ') }
                  : {})}
                selected={c.key === choice?.key}
                disabled={c.disabled !== null}
                accessibilityRole="radio"
                onPress={() => {
                  setPlaceKey(c.key)
                  setPage('form')
                }}
              />
            ))}
          </ListGroup>
        </View>
      </>
    )
  }
  if (page === 'agent' && agents) {
    return (
      <>
        <SheetHeader
          title={t('components.native-chat.workerDock.startAgent', 'Agent')}
          onBack={back}
        />
        <View style={styles.body}>
          <ListGroup>
            {agents.map((id) => (
              <ListRow
                key={id}
                title={workerAgentLabel(id)}
                leading={<MobileAgentIcon agentId={id} />}
                selected={id === agent}
                accessibilityRole="radio"
                onPress={() => {
                  setAgentPick(id)
                  setPage('form')
                }}
              />
            ))}
          </ListGroup>
        </View>
      </>
    )
  }
  const task = spec.trim()
  // Start waits for the hosts, so it never starts here before the default shows.
  const ready = task.length > 0 && places !== undefined && choice !== null
  const submit = () => {
    if (ready && choice) {
      onStart({ spec: task, place: choice.key, on: choice.on, pool: choice.pool, agent })
    }
  }
  return (
    <>
      <SheetHeader
        title={t('components.native-chat.workerDock.newWorkerTitle', 'New worker')}
        leading={{
          label: t('components.native-chat.workerDock.newWorkerCancel', 'Cancel'),
          onPress: onCancel
        }}
        trailing={{
          label: t('components.native-chat.workerDock.newWorkerStart', 'Start worker'),
          onPress: submit,
          disabled: !ready
        }}
      />
      <View style={styles.body}>
        <TextField
          value={spec}
          onChangeText={setSpec}
          autoFocus
          multiline
          placeholder={t('components.native-chat.workerDock.newWorkerTask', 'What should it do?')}
          accessibilityLabel={t(
            'components.native-chat.workerDock.newWorkerTask',
            'What should it do?'
          )}
          style={styles.field}
        />
        <ListGroup>
          <ListRow
            title={t('components.native-chat.workerDock.startRunsOn', 'Runs on')}
            value={choice?.label ?? '…'}
            navigates={choices.length > 1}
            {...(choices.length > 1 ? { onPress: () => setPage('place') } : {})}
          />
          {agents && agent ? (
            <ListRow
              title={t('components.native-chat.workerDock.startAgent', 'Agent')}
              value={workerAgentLabel(agent)}
              valueIcon={<MobileAgentIcon agentId={agent} size={14} />}
              navigates={agents.length > 1}
              {...(agents.length > 1 ? { onPress: () => setPage('agent') } : {})}
            />
          ) : null}
        </ListGroup>
      </View>
      <SettingsNote>
        {t(
          'components.native-chat.workerDock.newWorkerHint',
          'It starts as a worker of this chat and reports back here.'
        )}
      </SettingsNote>
    </>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  body: { marginTop: spacing.sm, gap: spacing.md },
  field: { minHeight: 96, alignItems: 'flex-start' as const }
}))
