import { useEffect, useState, type ReactNode } from 'react'
import { Shuffle } from 'lucide-react-native'
import type { BotAgent } from '../../../src/shared/bot-types'
import { ActionSheetModal } from '../components/sheets/ActionSheetModal'
import { HostKindIcon } from '../components/icons/HostKindIcon'
import { ListGroup } from '../components/list/ListGroup'
import { HostUpdateNotice } from '../host-update-notice/HostUpdateNotice'
import { SettingsNote } from '../settings/settings-screen-frame'
import { MobileAgentIcon } from '../components/icons/MobileAgentIcon'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useReduceMotion } from '../platform/accessibility/use-reduced-motion'
import { ListRow } from '../ui/components/ListRow'
import { Spinner } from '../ui/components/Progress'
import { Text } from '../ui/components/Text'
import { Icon } from '../ui/icon'
import { MotionSurface, Pressable, View } from '../ui/primitives'
import { pressScaleStyle } from '../ui/press'
import { useUiColors } from '../ui/theme/use-ui-colors'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { RpcRefusedError } from '../transport/rpc/rpc-refused-error'
import {
  refusedForOlderHostPurposeLimit,
  type BotProposal
} from '../../../src/shared/bots/bot-proposal'
import type { MobileBotAvatarSource } from './host-bot-row-facts'
import { botAgentLabel } from './mobile-bot-sheet-copy'
import { BOT_HERO_FACE, MobileBotAvatar } from './MobileBotAvatar'
import { botComputerUpdateTarget, type NewBotComputer } from './new-bot-computers'
import {
  readNewBotAgentChoices,
  readSignedInEmail,
  type NewBotAgentChoices
} from './new-bot-host-reads'

/** New bot's picture, with Another picture's shuffle on its corner. */
export function NewBotPicture(props: { avatar: MobileBotAvatarSource; onShuffle: () => void }) {
  const colors = useUiColors()
  const reduceMotion = useReduceMotion()
  const t = useMobileTranslation()
  return (
    <View>
      <MobileBotAvatar avatar={props.avatar} size={BOT_HERO_FACE} />
      <Pressable
        className="absolute -right-2 -bottom-2"
        onPress={props.onShuffle}
        hitSlop={10}
        accessibilityRole="button"
        accessibilityLabel={t('bots.new.shuffle', 'Another picture')}
      >
        {({ pressed }) => (
          <MotionSurface
            className="rounded-full bg-card p-1"
            style={pressScaleStyle(pressed, reduceMotion)}
          >
            <Icon icon={Shuffle} size={16} color={colors.mutedForeground} />
          </MotionSurface>
        )}
      </Pressable>
    </View>
  )
}

/** The chosen computer's agent choices; null until it answers. `read` may share one read across
 *  callers (`readOfferAgentChoices`). */
export function useNewBotAgentChoices(
  client: RpcClient | null,
  read: (client: RpcClient) => Promise<NewBotAgentChoices> = readNewBotAgentChoices
): NewBotAgentChoices | null {
  const [answer, setAnswer] = useState<{ client: RpcClient; choices: NewBotAgentChoices } | null>(
    null
  )
  useEffect(() => {
    if (!client) {
      return
    }
    let live = true
    void read(client).then((choices) => {
      if (live) {
        setAnswer({ client, choices })
      }
    })
    return () => {
      live = false
    }
  }, [client, read])
  return answer && answer.client === client ? answer.choices : null
}

/** A server signed in to another Orca account than the paired computer's: that account's email. */
export function useOtherOrcaAccount(
  server: RpcClient | null,
  paired: RpcClient | null
): string | null {
  const [answer, setAnswer] = useState<{ server: RpcClient; email: string | null } | null>(null)
  useEffect(() => {
    if (!server || !paired) {
      return
    }
    let live = true
    void Promise.all([readSignedInEmail(server), readSignedInEmail(paired)]).then(
      ([theirs, ours]) => {
        if (live) {
          setAnswer({ server, email: theirs && ours && theirs !== ours ? theirs : null })
        }
      }
    )
    return () => {
      live = false
    }
  }, [server, paired])
  return answer && answer.server === server ? answer.email : null
}

/** Runs on: the chosen computer; locked for a suggestion that takes workspaces over where they are. */
export function NewBotRunsOnRow(props: {
  computer: NewBotComputer | undefined
  locked: boolean
  onPick: () => void
}) {
  const t = useMobileTranslation()
  const title = t('bots.new.runsOn', 'Runs on')
  const label = props.computer?.label ?? ''
  return (
    <ListRow
      title={title}
      trailing={
        <PickedValue icon={<HostKindIcon hostId={props.computer?.hostId} size={16} />}>
          {label}
        </PickedValue>
      }
      navigates={!props.locked}
      accessibilityLabel={`${title}, ${label}`}
      {...(props.locked ? {} : { onPress: props.onPick })}
    />
  )
}

/** Agent: the chosen agent, which opens the computer's choices; null when the computer has none. */
export function NewBotAgentRow(props: {
  agent: BotAgent | null
  /** The computer hasn't said which agents it has yet: the row waits, as the desktop's picker does. */
  loading: boolean
  onPick: () => void
}) {
  const t = useMobileTranslation()
  const { agent } = props
  const title = t('bots.new.agent', 'Agent')
  const value = agent ? botAgentLabel(agent) : t('bots.new.noAgent', 'None')
  return (
    <ListRow
      title={title}
      trailing={
        <>
          <PickedValue icon={agent ? <MobileAgentIcon agentId={agent} size={16} /> : null}>
            {value}
          </PickedValue>
          {props.loading ? <Spinner /> : null}
        </>
      }
      navigates={agent !== null}
      accessibilityLabel={`${title}, ${value}`}
      // While the computer answers the row takes no taps, without dimming.
      {...(agent && !props.loading ? { onPress: props.onPick } : {})}
    />
  )
}

/** A picker row's value with its mark: body muted, as ListRow's own value. */
function PickedValue(props: { icon: ReactNode; children: string }) {
  return (
    <View className="max-w-[60%] shrink flex-row items-center gap-2">
      {props.icon}
      <Text variant="body" tone="muted" numberOfLines={1} className="shrink">
        {props.children}
      </Text>
    </View>
  )
}

/** The one thing true of the chosen computer that stops or changes the bot, under its rows. */
export function newBotComputerNote(
  t: ReturnType<typeof useMobileTranslation>,
  facts: { host: string; reachable: boolean; otherAccount: string | null; noAgents: boolean }
): string | null {
  if (!facts.reachable) {
    return t('bots.new.cantReach', 'Can’t reach {{host}}. Pick another computer.', {
      host: facts.host
    })
  }
  if (facts.noAgents) {
    return t('bots.new.noChatAgents', 'No chat agents available on {{host}}.', { host: facts.host })
  }
  return facts.otherAccount
    ? t(
        'bots.new.otherAccount',
        '{{host}} uses its own Orca account ({{email}}). Its bots post and connect as that account.',
        { host: facts.host, email: facts.otherAccount }
      )
    : null
}

export function NewBotComputerSheet(props: {
  visible: boolean
  computers: readonly NewBotComputer[]
  chosen: string | null
  onPick: (computerId: string) => void
  onClose: () => void
}) {
  const t = useMobileTranslation()
  return (
    <ActionSheetModal
      visible={props.visible}
      title={t('bots.new.computer', 'Computer')}
      message={t('bots.new.computerMessage', 'Where the bot runs.')}
      onClose={props.onClose}
      actions={props.computers.map((computer) => ({
        id: computer.id,
        label: computer.label,
        renderIcon: () => <HostKindIcon hostId={computer.hostId} size={16} />,
        checked: computer.id === props.chosen,
        disabled: computer.refusal !== undefined,
        ...(computer.refusal ? { hint: computer.refusal } : {}),
        onPress: () => props.onPick(computer.id)
      }))}
    />
  )
}

export function NewBotAgentSheet(props: {
  visible: boolean
  hostLabel: string
  agents: readonly BotAgent[]
  chosen: BotAgent
  onPick: (agent: BotAgent) => void
  onClose: () => void
}) {
  const t = useMobileTranslation()
  return (
    <ActionSheetModal
      visible={props.visible}
      title={t('bots.new.agent', 'Agent')}
      message={t('bots.new.agentOn', 'On {{host}}.', { host: props.hostLabel })}
      onClose={props.onClose}
      actions={props.agents.map((agent) => ({
        id: agent,
        label: botAgentLabel(agent),
        renderIcon: () => <MobileAgentIcon agentId={agent} size={16} />,
        checked: agent === props.chosen,
        onPress: () => props.onPick(agent)
      }))}
    />
  )
}

/** The computer refused a purpose over 200 characters because its Orca is older. */
export function NewBotPurposeUpdateNotice(props: {
  computer: NewBotComputer | undefined
  /** The computer that refused; a later pick of another computer hides the notice. */
  refusedBy: string | null
}) {
  const t = useMobileTranslation()
  return props.refusedBy === null || props.refusedBy !== props.computer?.id ? null : (
    <NewBotUpdateNotice
      computer={props.computer}
      feature={t(
        'bots.new.longerPurposeNeedsNewerOrca',
        'What it’s for is over 200 characters. Shorten it, or update for longer ones.'
      )}
    />
  )
}

/** The computer's Orca is too old to list other apps' bots to import. */
export function NewBotImportUpdateNotice(props: { computer: NewBotComputer | undefined }) {
  const t = useMobileTranslation()
  return (
    <NewBotUpdateNotice
      computer={props.computer}
      feature={t('bots.import.needsNewerOrca', 'Importing bots needs a newer version.')}
    />
  )
}

// The notice names the computer with its Update, or the server it updates.
function NewBotUpdateNotice(props: { computer: NewBotComputer | undefined; feature: string }) {
  return props.computer ? (
    <ListGroup>
      <HostUpdateNotice
        variant="row"
        feature={props.feature}
        {...botComputerUpdateTarget(props.computer)}
      />
    </ListGroup>
  ) : null
}

/** The computer refused the purpose for its length because its Orca is older than the 200-character cap. */
export function isOlderHostPurposeRefusal(error: unknown, purpose: string): boolean {
  return (
    error instanceof RpcRefusedError &&
    refusedForOlderHostPurposeLimit(error.code, error.message, purpose)
  )
}

/** The agent a card asked for, which the computer only offers to install first: not picked at first. */
export function askedNotRunnable(
  seed: NewBotSeed | undefined,
  agent: BotAgent,
  answer: NewBotAgentChoices | null
): boolean {
  return Boolean(
    seed?.askedBy && seed.agent === agent && answer?.unavailable?.[agent] !== undefined
  )
}

/** The owner's pick, else the seed's agent, while the computer offers it; until it answers, kept. A
 *  card's asked-for agent the computer would only install first isn't picked for the owner. */
export function keptAgent(
  picked: BotAgent | undefined,
  seed: NewBotSeed | undefined,
  answer: NewBotAgentChoices | null
): BotAgent | undefined {
  const wanted = picked ?? seed?.agent
  const choices = answer?.agents
  if (!wanted || !choices?.length) {
    return wanted
  }
  return choices.includes(wanted) && (picked || !askedNotRunnable(seed, wanted, answer))
    ? wanted
    : undefined
}

export type NewBotSeed = {
  proposal: BotProposal
  /** The card's asked-for agent, else the proposer's; absent when this build doesn't know it. */
  agent?: BotAgent
  /** The proposer, when its card asked for `agent`. */
  askedBy?: string
  fromOffer?: { botId: string; offerId: string }
  /** Its first turn is the hand-over, sent once the workspace moved. */
  takingOver?: true
  /** "Proposed by …" under the title. */
  origin: string
}

/** Under Agent, until the owner picks one (`picked`): the agent a bot's card asked for (`askedBy`), and when
 *  the computer `on` can't run it, so the form shows the computer's own. */
export function NewBotAskedAgentNote(props: {
  seed: NewBotSeed | undefined
  picked: BotAgent | undefined
  answer: NewBotAgentChoices | null
  on: string | undefined
}) {
  const t = useMobileTranslation()
  const { seed, answer } = props
  if (!seed?.askedBy || !seed.agent || props.picked || !answer?.agents.length) {
    return null
  }
  const values = {
    bot: seed.askedBy,
    agent: botAgentLabel(seed.agent),
    computer: props.on || t('bots.link.computer', 'your computer')
  }
  return (
    <SettingsNote>
      {answer.agents.includes(seed.agent) && !askedNotRunnable(seed, seed.agent, answer)
        ? t('bots.new.agentAsked', '{{bot}} asked for {{agent}}.', values)
        : t(
            'bots.new.agentAskedUnavailableOn',
            '{{bot}} asked for {{agent}}, which {{computer}} can’t run.',
            values
          )}
    </SettingsNote>
  )
}
