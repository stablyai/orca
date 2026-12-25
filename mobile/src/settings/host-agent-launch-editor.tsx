import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { TuiAgent } from '../../../src/shared/agent-launch/catalog/tui-agent'
import { AGENT_LAUNCH_SETTINGS_MOBILE_CAPABILITY } from '../../../src/shared/agent-launch/contracts/agent-launch-runtime-capability'
import { isNativeChatShellEnvironmentName } from '../../../src/shared/native-chat/settings/native-chat-shell-environment'
import { MOBILE_AGENT_CATALOG } from '../agents/mobile-agent-catalog'
import { mobileTuiAgentLabel } from '../agents/mobile-tui-agents'
import { MobileAgentIcon } from '../components/icons/MobileAgentIcon'
import { ListRow } from '../components/list/ListGroup'
import { PickerModal, type PickerOption } from '../components/sheets/PickerModal'
import { TextInputModal } from '../components/sheets/TextInputModal'
import type { Translate } from '../i18n/mobile-i18n'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { isRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'
import {
  argumentsMutation,
  isSecretLookingEnvironmentName,
  type HostAgentLaunch,
  type HostAgentLaunchMutation,
  type HostDefaultAgent
} from './host-agent-launch-model'
import { hostAgentLaunchMutate, hostAgentLaunchRead } from './host-agent-launch-operations'
import { SettingsEmptyRow, SettingsSection } from './settings-screen-frame'

/** A reload after an unconfirmed save: still waiting, showing the host's reply, or neither. */
export type HostSettingsReload = 'pending' | 'current' | 'stale'

const AUTO = 'auto'
const BLANK = 'blank'

type Sheet =
  | { kind: 'default-agent' | 'agent' }
  // Agent and draft are fixed at open, so a late save reply can't retarget or replace them.
  | { kind: 'arguments'; agent: TuiAgent; initial: string }
  | { kind: 'environment-name'; agent: TuiAgent }
  | { kind: 'environment-actions' | 'environment-value'; agent: TuiAgent; name: string }
  | null

function defaultAgentLabel(agent: HostDefaultAgent, t: Translate): string {
  if (agent === null) {
    return t('settings.hostAgentLaunch.defaultAgentAuto', 'Auto')
  }
  return agent === BLANK
    ? t('settings.hostAgentLaunch.blankTerminal', 'Blank Terminal')
    : mobileTuiAgentLabel(agent)
}

/** Agents a person can pick here: the host's enabled ones, plus any it still keeps settings for. */
function editableAgents(launch: HostAgentLaunch): TuiAgent[] {
  const configured = new Set<string>([
    ...Object.keys(launch.args),
    ...Object.keys(launch.environmentNames)
  ])
  return MOBILE_AGENT_CATALOG.map((entry) => entry.id).filter(
    (agent) => !launch.disabledTuiAgents.includes(agent) || configured.has(agent)
  )
}

function initialAgent(launch: HostAgentLaunch, agents: readonly TuiAgent[]): TuiAgent | null {
  const preferred = launch.defaultTuiAgent
  return preferred !== null && preferred !== BLANK && agents.includes(preferred)
    ? preferred
    : (agents[0] ?? null)
}

/**
 * The computer's default agent and each agent's arguments and environment. Shown only when the
 * computer says a phone may change them; values of saved variables never leave the computer.
 */
export function useHostAgentLaunchEditor({
  client,
  hostCapabilities,
  hostName,
  enqueue,
  onFailed,
  onUnconfirmed
}: {
  client: RpcClient | null
  hostCapabilities: readonly string[]
  hostName: string | undefined
  /** The screen's write queue, so launch changes take turns with its other writes. */
  enqueue: (run: () => Promise<void>) => Promise<void>
  onFailed: () => void
  /** The save's reply was lost, so the host may or may not have kept it; the editor reloads. */
  onUnconfirmed: () => void
}): {
  loaded: boolean
  available: boolean
  reload: HostSettingsReload
  sections: ReactNode
  overlays: ReactNode
} {
  const t = useMobileTranslation()
  const accepts = hostCapabilities.includes(AGENT_LAUNCH_SETTINGS_MOBILE_CAPABILITY)
  const [launch, setLaunch] = useState<HostAgentLaunch | null>(null)
  const [loaded, setLoaded] = useState(false)
  // A failed read isn't an answer: only a successful one can show the host lacks these settings.
  const [readFailed, setReadFailed] = useState(false)
  const [readAttempt, setReadAttempt] = useState(0)
  const [reload, setReload] = useState<HostSettingsReload>('pending')
  // Only saves that reply with full settings make an earlier read stale.
  const savesLanded = useRef(0)
  const [picked, setPicked] = useState<TuiAgent | null>(null)
  const [sheet, setSheet] = useState<Sheet>(null)
  // The sheet whose save failed: it stays open with its draft, and says so under the field.
  const [failedSheet, setFailedSheet] = useState<Sheet>(null)
  const openValueSheet = sheet?.kind === 'environment-value' ? sheet : null
  // The drawer still draws its field while it closes, so keep the last value sheet (and its mask) until it's gone.
  const [closingValueSheet, setClosingValueSheet] = useState(openValueSheet)
  useEffect(() => {
    if (openValueSheet) {
      setClosingValueSheet(openValueSheet)
    }
  }, [openValueSheet])

  useEffect(() => {
    if (!client || !accepts) {
      setLoaded(!accepts)
      return
    }
    let cancelled = false
    const savesAtStart = savesLanded.current
    setReadFailed(false)
    setReload('pending')
    setLoaded(false)
    void hostAgentLaunchRead
      .request(client)
      .then((reply) => {
        const verdict = hostAgentLaunchRead.interpret(reply)
        if (cancelled) {
          return
        }
        // A save that replied meanwhile already showed newer settings.
        if (savesAtStart !== savesLanded.current) {
          setReload('current')
          return
        }
        if (verdict.accepted && verdict.value) {
          setLaunch(verdict.value)
          setReload('current')
        } else {
          // A refused or unreadable reply confirms nothing: keep what's shown, or offer Retry.
          setReadFailed(true)
          setReload('stale')
        }
      })
      .catch(() => {
        if (!cancelled) {
          setReadFailed(true)
          setReload('stale')
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoaded(true)
        }
      })
    return () => {
      cancelled = true
    }
  }, [client, accepts, readAttempt])

  /** True when the sheet can close: the host saved, or may have and the editor reloads. */
  async function mutate(mutation: HostAgentLaunchMutation): Promise<boolean> {
    if (!client) {
      return false
    }
    let settled = false
    await enqueue(async () => {
      try {
        const reply = await hostAgentLaunchMutate.request(client, mutation)
        const verdict = hostAgentLaunchMutate.interpret(reply)
        if (!verdict.accepted || !verdict.value) {
          throw new Error('refused')
        }
        savesLanded.current += 1
        setLaunch(verdict.value)
        settled = true
      } catch (error) {
        if (isRpcDeliveryUnknown(error)) {
          onUnconfirmed()
          setReload('pending')
          setReadAttempt((attempt) => attempt + 1)
          settled = true
          return
        }
        onFailed()
      }
    })
    return settled
  }

  async function mutateAndClose(mutation: HostAgentLaunchMutation): Promise<void> {
    const origin = sheet
    if (await mutate(mutation)) {
      // The user may have cancelled this sheet and opened another while the save was in flight.
      setSheet((current) => (current === origin ? null : current))
    } else {
      setFailedSheet(origin)
    }
  }
  const saveError = (shown: Sheet): string | null =>
    shown !== null && shown === failedSheet
      ? t(
          'settings.hostChatSettings.writeFailed',
          'This computer didn’t save the change. Try again.'
        )
      : null

  if (accepts && client && !launch && readFailed) {
    const sections = (
      <SettingsSection title={t('settings.hostAgentLaunch.sectionTitle', 'Agents')}>
        <SettingsEmptyRow>
          {t(
            'settings.hostAgentLaunch.readFailed',
            'Couldn’t load this computer’s agent settings.'
          )}
        </SettingsEmptyRow>
        <ListRow
          title={t('common.retry', 'Retry')}
          accent
          onPress={() => setReadAttempt((attempt) => attempt + 1)}
          testID="host-agent-launch-retry"
        />
      </SettingsSection>
    )
    return { loaded, available: true, reload, sections, overlays: null }
  }
  if (!accepts || !client || !launch) {
    return { loaded, available: false, reload, sections: null, overlays: null }
  }

  const agents = editableAgents(launch)
  const agent = picked !== null && agents.includes(picked) ? picked : initialAgent(launch, agents)
  const args = agent ? (launch.args[agent] ?? '') : ''
  const names = agent ? (launch.environmentNames[agent] ?? []) : []
  const agentLabel = agent ? mobileTuiAgentLabel(agent) : ''
  const defaultTitle = t('settings.hostAgentLaunch.defaultAgentTitle', 'Default agent')
  const agentOptions: PickerOption<string>[] = agents.map((id) => ({
    value: id,
    label: mobileTuiAgentLabel(id),
    renderIcon: () => <MobileAgentIcon agentId={id} size={18} />
  }))
  const defaultOptions: PickerOption<string>[] = [
    { value: AUTO, label: defaultAgentLabel(null, t) },
    { value: BLANK, label: defaultAgentLabel(BLANK, t) },
    ...agentOptions.filter((option) => !launch.disabledTuiAgents.includes(option.value))
  ]
  const valueSheet = openValueSheet ?? closingValueSheet
  const actionsSheet = sheet?.kind === 'environment-actions' ? sheet : null
  const argumentsSheet = sheet?.kind === 'arguments' ? sheet : null
  const nameSheet = sheet?.kind === 'environment-name' ? sheet : null

  const sections = (
    <>
      <SettingsSection
        title={t('settings.hostAgentLaunch.sectionTitle', 'Agents')}
        footer={t(
          'settings.hostAgentLaunch.defaultAgentFooter',
          'The agent new tabs and workspaces on this computer start with.'
        )}
      >
        <ListRow
          title={defaultTitle}
          value={defaultAgentLabel(launch.defaultTuiAgent, t)}
          picker
          onPress={() => setSheet({ kind: 'default-agent' })}
          testID="host-agent-default"
        />
      </SettingsSection>
      {agent ? (
        <SettingsSection
          title={t('settings.hostAgentLaunch.launchTitle', 'Launch settings')}
          footer={t(
            'settings.hostAgentLaunch.launchFooter',
            'Arguments and environment variables this computer adds when it starts the agent. Saved values stay on the computer.'
          )}
        >
          <ListRow
            title={t('settings.hostAgentLaunch.agentTitle', 'Agent')}
            value={agentLabel}
            picker
            onPress={() => setSheet({ kind: 'agent' })}
            testID="host-agent-launch-agent"
          />
          <ListRow
            title={t('settings.hostAgentLaunch.argumentsTitle', 'Arguments')}
            subtitle={args || t('settings.hostAgentLaunch.argumentsEmpty', 'None')}
            subtitleMono={args.length > 0}
            navigates
            onPress={() => setSheet({ kind: 'arguments', agent, initial: args })}
            testID="host-agent-launch-arguments"
          />
          {names.map((name) => (
            <ListRow
              key={name}
              title={name}
              value={t('settings.hostAgentLaunch.savedValue', 'Saved')}
              navigates
              onPress={() => setSheet({ kind: 'environment-actions', agent, name })}
            />
          ))}
          <ListRow
            title={t('settings.hostAgentLaunch.addVariable', 'Add environment variable')}
            accent
            onPress={() => setSheet({ kind: 'environment-name', agent })}
            testID="host-agent-launch-add-variable"
          />
        </SettingsSection>
      ) : null}
    </>
  )

  const overlays = (
    <>
      <PickerModal<string>
        visible={sheet?.kind === 'default-agent'}
        title={defaultTitle}
        subtitle={hostName}
        options={defaultOptions}
        selected={launch.defaultTuiAgent ?? AUTO}
        onSelect={(value) => {
          const next: HostDefaultAgent =
            value === AUTO
              ? null
              : value === BLANK
                ? BLANK
                : (agents.find((a) => a === value) ?? null)
          void mutate({ type: 'default', agent: next })
        }}
        onClose={() => setSheet(null)}
      />
      <PickerModal<string>
        visible={sheet?.kind === 'agent'}
        title={t('settings.hostAgentLaunch.agentTitle', 'Agent')}
        subtitle={hostName}
        options={agentOptions}
        selected={agent ?? ''}
        onSelect={(value) => setPicked(agents.find((a) => a === value) ?? null)}
        onClose={() => setSheet(null)}
        searchable
      />
      <TextInputModal
        visible={argumentsSheet !== null}
        title={t('settings.hostAgentLaunch.argumentsTitle', 'Arguments')}
        subtitle={argumentsSheet ? mobileTuiAgentLabel(argumentsSheet.agent) : agentLabel}
        defaultValue={argumentsSheet?.initial ?? ''}
        placeholder={t('settings.hostAgentLaunch.argumentsPlaceholder', 'e.g. --verbose')}
        allowEmpty
        error={saveError(argumentsSheet)}
        onSubmit={(value) => {
          if (argumentsSheet) {
            void mutateAndClose(argumentsMutation(launch, argumentsSheet.agent, value))
          }
        }}
        onCancel={() => setSheet(null)}
      />
      <TextInputModal
        visible={nameSheet !== null}
        title={t('settings.hostAgentLaunch.variableNameTitle', 'Environment variable name')}
        subtitle={nameSheet ? mobileTuiAgentLabel(nameSheet.agent) : agentLabel}
        placeholder={t('settings.hostAgentLaunch.variableNamePlaceholder', 'Variable name')}
        onSubmit={(value) => {
          if (nameSheet && isNativeChatShellEnvironmentName(value)) {
            setSheet({ kind: 'environment-value', agent: nameSheet.agent, name: value })
          }
        }}
        onCancel={() => setSheet(null)}
        submitLabel={t('settings.hostAgentLaunch.next', 'Next')}
      />
      <TextInputModal
        visible={openValueSheet !== null}
        title={t('settings.hostAgentLaunch.variableValueTitle', 'Value for {{name}}', {
          name: valueSheet?.name ?? ''
        })}
        subtitle={valueSheet ? mobileTuiAgentLabel(valueSheet.agent) : agentLabel}
        placeholder={
          valueSheet && (launch.environmentNames[valueSheet.agent] ?? []).includes(valueSheet.name)
            ? t('settings.hostAgentLaunch.replaceValue', 'Saved value · enter to replace')
            : t('settings.hostAgentLaunch.value', 'Value')
        }
        secureTextEntry={valueSheet ? isSecretLookingEnvironmentName(valueSheet.name) : false}
        allowEmpty
        keepWhitespace
        error={saveError(openValueSheet)}
        onSubmit={(value) => {
          if (openValueSheet) {
            void mutateAndClose({
              type: 'environment-set',
              agent: openValueSheet.agent,
              name: openValueSheet.name,
              value
            })
          }
        }}
        onCancel={() => setSheet(null)}
        onAfterClose={() => setClosingValueSheet(null)}
      />
      <PickerModal<string>
        visible={actionsSheet !== null}
        title={actionsSheet?.name ?? ''}
        subtitle={actionsSheet ? mobileTuiAgentLabel(actionsSheet.agent) : agentLabel}
        options={[
          { value: 'replace', label: t('settings.hostAgentLaunch.replace', 'Replace value') },
          { value: 'remove', label: t('settings.hostAgentLaunch.remove', 'Remove') }
        ]}
        selected=""
        onSelect={(value) => {
          if (!actionsSheet) {
            return
          }
          const { agent: sheetAgent, name } = actionsSheet
          if (value === 'replace') {
            setSheet({ kind: 'environment-value', agent: sheetAgent, name })
            return
          }
          void mutateAndClose({ type: 'environment-remove', agent: sheetAgent, name })
        }}
        onClose={() =>
          setSheet((current) => (current?.kind === 'environment-actions' ? null : current))
        }
      />
    </>
  )

  return { loaded, available: true, reload, sections, overlays }
}
