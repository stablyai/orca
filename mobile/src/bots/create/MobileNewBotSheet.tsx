import { useState } from 'react'
import { Keyboard, View } from 'react-native'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { BottomDrawerModalHost } from '../../components/bottom-drawer/bottom-drawer-modal-host'
import { MessageBox } from '../../components/composer-input/MessageBox'
import { TextField } from '../../components/composer-input/TextField'
import { ListGroup } from '../../components/list/ListGroup'
import { ConfirmModal } from '../../components/sheets/ConfirmModal'
import { MobileBotFormHeader } from '../core/MobileBotFormHeader'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { triggerError, triggerSuccess } from '../../platform/haptics/haptics'
import { SettingsNote } from '../../settings/settings-screen-frame'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useRuntimeCapability } from '../../transport/connection/use-runtime-capability'
import { BOTS_AVATAR_COLOR_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { DEFAULT_BOT_AVATAR_COLOR } from '#shared/bots/avatars/bot-avatar-color'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { isBotMascotId, mascotAvatar, randomMascotAvatar } from '../../../../src/shared/bot-avatar'
import {
  BOT_PURPOSE_MAX_LENGTH,
  proposalCreateParams,
  type BotProposal
} from '../../../../src/shared/bots/create/bot-proposal'
import { botTemplate } from '../../../../src/shared/bots/create/bot-templates'
import { botTemplateWord } from '../../../../src/shared/bots/create/bot-template-text'
import { MobileBotTemplatesSheet } from './MobileBotTemplatesSheet'
import { MobileNewBotSources } from './MobileNewBotSources'
import { MobileBotImportSheet, type BotImportFrom } from './MobileBotImportSheet'
import { MobileBotShareReceiveSheet } from '../sharing/MobileBotShareReceiveSheet'
import { useBotImportSources } from './bot-import-host-reads'
import { BOT_NAME_MAX_LENGTH, type BotAgent } from '../../../../src/shared/bot-types'
import { botCreate } from '../core/bot-sheet-operations'
import { sendBotCreate } from '../core/send-bot-create'
import type { ListedBot, PhoneBot } from '../core/host-bots-operations'
import { mobileBotAvatarSource } from '../host-bot-row-facts'
import type { NewBotComputer } from './new-bot-computers'
import { groupFieldStylesSheet } from '../../components/composer-input/composer-input-styles'
import {
  newBotComputerNote,
  NewBotAgentRow,
  NewBotColorRow,
  NewBotAskedAgentNote,
  keptAgent,
  type NewBotSeed,
  NewBotAgentSheet,
  NewBotComputerSheet,
  NewBotPicture,
  NewBotImportUpdateNotice,
  NewBotPurposeUpdateNotice,
  isOlderHostPurposeRefusal,
  NewBotRunsOnRow,
  useNewBotAgentChoices,
  useOtherOrcaAccount
} from './MobileNewBotPickers'
import {
  MobileAgentHostContext,
  mobileAgentHostKey,
  useMobileAgentHostScope
} from '../../agents/mobile-agent-host-context'

type NewBotSheetProps = {
  visible: boolean
  /** The computer it starts on, by `NewBotComputer.id`; Runs on changes it. */
  computerId: string | null
  /** Runs on's choices: this computer, then each server. */
  computers: readonly NewBotComputer[]
  /** The bots on a computer now, so a template's name is free there ("Pull request review 2"), and a
   *  link one was made from offers that bot. */
  botsOn: (computerId: string) => readonly ListedBot[]
  /** Opens a bot already made from a pasted link or an earlier import, `homeDraft` in its Home Chat;
   *  absent, From a link doesn't show. */
  onOpenBot?: (bot: ListedBot, computer: NewBotComputer, homeDraft?: string) => void
  /** The route to a computer's bots.create; null once it can't be reached. */
  clientFor: (computerId: string) => RpcClient | null
  /** The route to the paired computer that reaches it, whose Orca account a server's is compared with. */
  pairedClientFor: (computerId: string) => RpcClient | null
  onClose: () => void
  /** The form's drawer finished closing, when a picker hasn't replaced it. */
  onAfterClose?: () => void
  /** The bot the computer made; its Home opens next, where it speaks first. */
  onCreated: (bot: PhoneBot, computer: NewBotComputer) => void
  /** A filled-in form, on a computer it pins: an offer card's proposal, whose bot answers that card,
   *  or Hand to bot's, whose bot takes the workspace over. */
  seed?: NewBotSeed
}

/** New bot from the Bots list: the desktop dialog's picture, name, agent and computer. Each opening
 *  gets its own form, so a template picked and cancelled never carries into the next New bot, and a
 *  late answer lands on a form that is gone. */
export function MobileNewBotSheet(props: NewBotSheetProps) {
  const [form, setForm] = useState({ open: props.visible, key: 0 })
  if (form.open !== props.visible) {
    setForm({ open: props.visible, key: props.visible ? form.key + 1 : form.key })
  }
  return <NewBotForm key={form.key} {...props} />
}

// Keep the preview and the create request on the same default for older computers.
function newBotColorParams(takesColor: boolean, color: string) {
  return takesColor && color !== DEFAULT_BOT_AVATAR_COLOR ? { avatarColor: color } : {}
}

function NewBotForm(props: NewBotSheetProps) {
  const groupFieldStyles = useThemedStyles(groupFieldStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { seed } = props
  const [typedName, setTypedName] = useState<string | null>(null)
  const [purpose, setPurpose] = useState('')
  const [computerId, setComputerId] = useState(props.computerId)
  // The owner's own pick; until then the seed's agent (`keptAgent`).
  const [picked, setPicked] = useState<BotAgent | undefined>()
  const [draftAvatar, setDraftAvatar] = useState(() =>
    seed?.proposal.mascot && isBotMascotId(seed.proposal.mascot)
      ? mascotAvatar(seed.proposal.mascot)
      : randomMascotAvatar(null)
  )
  const [color, setColor] = useState<string>(DEFAULT_BOT_AVATAR_COLOR)
  const [submission, setSubmission] = useState<{ takesColor: boolean } | null>(null)
  const creating = submission !== null
  const [error, setError] = useState<string | null>(null)
  // The computer refused a longer purpose because its Orca is older: the update notice, not an error.
  const [purposeRefusedBy, setPurposeRefusedBy] = useState<string | null>(null)
  // Keep the draft intact while trying a template. An offer or handover stays pinned.
  const [choice, setChoice] = useState<{ proposal: BotProposal; avatar: string } | null>(null)
  const proposal = seed?.proposal ?? choice?.proposal
  const name = typedName ?? proposal?.name ?? ''
  const avatar = choice?.avatar ?? draftAvatar
  const [picking, setPicking] = useState<'template' | 'computer' | 'agent' | null>(null)
  // While the computer makes the bot the form stays as it is, as the desktop dialog does.
  const pick = (next: 'template' | 'computer' | 'agent') => {
    if (!creating) {
      setPicking(next)
    }
  }
  // Import from another app stays under the computer and agent pickers it opens.
  const [importing, setImporting] = useState(false)
  // From a link stays under the computer and agent pickers it opens.
  const [receiving, setReceiving] = useState(false)
  const typed = Boolean(typedName?.trim() || purpose.trim())
  const [askingToDiscard, setAskingToDiscard] = useState(false)
  const leave = () => {
    if (!typed) {
      props.onClose()
      return
    }
    // The app's own sheets open at the bottom edge, under a keyboard that is already up.
    Keyboard.dismiss()
    setAskingToDiscard(true)
  }
  const listed = props.computers.find((entry) => entry.id === computerId)
  // A chosen computer that drops out keeps its name, unreachable, so Runs on can move the draft.
  const [lastChosen, setLastChosen] = useState(listed)
  if (listed && listed !== lastChosen) {
    setLastChosen(listed)
  }
  const computer = listed ?? (computerId === lastChosen?.id ? lastChosen : undefined)
  const client = listed && listed.refusal === undefined ? props.clientFor(listed.id) : null
  const hostTakesColor = useRuntimeCapability(
    client,
    props.visible,
    BOTS_AVATAR_COLOR_RUNTIME_CAPABILITY
  )
  // The host can report color support after the create request is already in flight.
  const takesColor = submission?.takesColor ?? hostTakesColor
  const setCreating = (busy: boolean) => setSubmission(busy ? { takesColor } : null)
  const colorParams = newBotColorParams(takesColor, color)
  const answer = useNewBotAgentChoices(client)
  const choices = answer?.agents ?? null
  const importRead = useBotImportSources(seed ? null : client)
  // The kept agent moves to the computer's default (else by rank) when it lacks it, as does none
  // kept; until it answers, the kept one shows.
  const kept = keptAgent(picked, seed, answer)
  const agent = kept ?? answer?.defaultAgent ?? choices?.[0] ?? 'claude'
  const otherAccount = useOtherOrcaAccount(
    computer?.hostId.startsWith('runtime:') ? client : null,
    computer ? props.pairedClientFor(computer.id) : null
  )
  // Runs on shows when there is another computer to pick, and, locked, for a seed's pinned one.
  const choosesComputer = props.computers.length > 1 || seed !== undefined || !listed
  const locked = seed !== undefined
  const canSwitch =
    !locked &&
    props.computers.some((entry) => entry.id !== computerId && entry.refusal === undefined)
  const trimmed = name.trim()
  const template = botTemplate(proposal?.templateId)
  // Until the computer says which agents it has, or when it has none, it makes no bot, as the desktop's New bot.
  const agentsReady = client !== null && choices !== null && choices.length > 0
  const ready = trimmed.length > 0 && agentsReady

  // An import names its bot on its own page.
  const create = async (imported?: { name: string; importFrom: BotImportFrom }) => {
    if (!(imported ? agentsReady : ready) || creating || !client || !computer) {
      return
    }
    setCreating(true)
    setError(null)
    setPurposeRefusedBy(null)
    // A typed purpose seeds SOUL.md as a template's does.
    const made = proposal ?? { name: trimmed, purpose: purpose.trim() }
    try {
      const { bot } = botCreate.interpret(
        await sendBotCreate(client, botCreate.operation.method, (host, clientWriteId) =>
          botCreate.request(host, {
            clientWriteId,
            ...colorParams,
            ...(imported
              ? { name: imported.name, agent, avatar, importFrom: imported.importFrom }
              : {
                  // A workspace with no note or branch words seeds no purpose: a plain bot, as on the desktop.
                  ...(made.purpose.trim()
                    ? proposalCreateParams({ ...made, name: trimmed }, agent, {
                        templatePackages: computer?.templatePackages === true,
                        templateNameShown: template
                          ? botTemplateWord(template, 'name', t)
                          : undefined,
                        ...(seed?.fromOffer ? { fromOffer: seed.fromOffer } : {})
                      })
                    : { name: trimmed, agent }),
                  avatar,
                  ...(seed?.takingOver ? { takingOver: true as const } : {})
                })
          })
        )
      )
      setTypedName(null)
      setPurpose('')
      setChoice(null)
      setDraftAvatar(randomMascotAvatar(null))
      setColor(DEFAULT_BOT_AVATAR_COLOR)
      triggerSuccess()
      props.onCreated(bot, computer)
    } catch (error) {
      triggerError()
      if (isOlderHostPurposeRefusal(error, made.purpose)) {
        setPurposeRefusedBy(computer.id)
        return
      }
      setError(
        error instanceof Error ? error.message : t('bots.new.failed', 'Couldn’t create the bot')
      )
    } finally {
      setCreating(false)
    }
  }

  const leaveImport = () => {
    setError(null)
    setImporting(false)
  }
  const removeTemplate = () => {
    setChoice(null)
    setPurposeRefusedBy(null)
    setError(null)
  }
  const picture = mobileBotAvatarSource({ name, avatar, ...colorParams })
  const pictureView = (
    <NewBotPicture
      avatar={picture}
      disabled={creating}
      onShuffle={() => {
        const next = randomMascotAvatar(avatar)
        if (choice) {
          setChoice({ ...choice, avatar: next })
        } else {
          setDraftAvatar(next)
        }
      }}
    />
  )
  const pickerRows = [
    ...(choosesComputer
      ? [
          <NewBotRunsOnRow
            key="runs-on"
            computer={computer}
            locked={locked || (!listed && props.computers.length === 0)}
            busy={creating}
            onPick={() => pick('computer')}
          />
        ]
      : []),
    ...(takesColor && !receiving && picture.kind === 'mascot'
      ? [
          <NewBotColorRow
            key="color"
            mascot={picture.id}
            chosen={color}
            busy={creating}
            onPick={setColor}
          />
        ]
      : []),
    <NewBotAgentRow
      key="agent"
      agent={agentsReady ? agent : null}
      loading={client !== null && choices === null}
      busy={creating}
      onPick={() => pick('agent')}
    />
  ]
  const note =
    listed?.refusal ??
    newBotComputerNote(t, {
      host: computer?.label ?? t('bots.link.computer', 'your computer'),
      reachable: client !== null,
      canSwitch,
      otherAccount,
      noAgents: choices?.length === 0
    })
  const pickerNote = note ? <SettingsNote>{note}</SettingsNote> : null

  const contextHost = useMobileAgentHostScope()
  const agentHost =
    client?.getHostScope?.() ??
    (computer
      ? computer.id.includes('\n')
        ? mobileAgentHostKey(computer.id)
        : mobileAgentHostKey(contextHost, computer.hostId)
      : contextHost)
  return (
    <MobileAgentHostContext.Provider value={agentHost}>
      {/* iOS cannot present over a closing sibling Modal; the form and its pickers share one. */}
      <BottomDrawerModalHost>
        <MobileBotTemplatesSheet
          visible={props.visible && picking === 'template'}
          botNames={
            picking === 'template' && computer
              ? props.botsOn(computer.id).map((bot) => bot.name)
              : []
          }
          onClose={() => setPicking(null)}
          onPick={(pick) => {
            setPicking(null)
            if ('blank' in pick) {
              removeTemplate()
              return
            }
            setError(null)
            setPurposeRefusedBy(null)
            if (!trimmed) {
              setTypedName(null)
            }
            setChoice({
              proposal: pick.proposal,
              avatar: pick.proposal.mascot ? mascotAvatar(pick.proposal.mascot) : draftAvatar
            })
          }}
        />
        <NewBotComputerSheet
          visible={props.visible && picking === 'computer'}
          computers={props.computers}
          chosen={computerId}
          onPick={(id) => {
            setError(null)
            setComputerId(id)
          }}
          onClose={() => setPicking(null)}
        />
        <NewBotAgentSheet
          visible={props.visible && picking === 'agent'}
          hostLabel={computer?.label ?? ''}
          agents={choices?.length ? choices : [agent]}
          chosen={agent}
          onPick={setPicked}
          onClose={() => setPicking(null)}
        />
        <MobileBotImportSheet
          // A folder or pick from one computer never goes to another.
          key={computerId ?? ''}
          visible={props.visible && importing && picking === null}
          hostLabel={computer?.label ?? ''}
          updateNotice={<NewBotImportUpdateNotice computer={computer} />}
          client={client}
          read={importRead}
          picture={pictureView}
          pickerRows={pickerRows}
          pickerNote={pickerNote}
          ready={agentsReady}
          bots={computer ? props.botsOn(computer.id) : []}
          onUpdate={
            props.onOpenBot && computer
              ? (bot, draft) => props.onOpenBot?.(bot, computer, draft)
              : null
          }
          creating={creating}
          error={error}
          onBack={leaveImport}
          onClose={leaveImport}
          onAfterClose={props.onAfterClose}
          onCreate={(importName, importFrom) => void create({ name: importName, importFrom })}
        />
        {props.onOpenBot ? (
          <MobileBotShareReceiveSheet
            visible={props.visible && receiving && picking === null}
            client={client}
            bots={computer ? props.botsOn(computer.id) : []}
            agent={agent}
            pickerRows={pickerRows}
            pickerNote={pickerNote}
            ready={agentsReady}
            creating={creating}
            setCreating={setCreating}
            onBack={() => setReceiving(false)}
            // Text typed before it stays: closing goes back to that form.
            onClose={typed ? () => setReceiving(false) : props.onClose}
            onAfterClose={props.onAfterClose}
            onCreated={(bot) => computer && props.onCreated(bot, computer)}
            onOpenBot={(bot) => computer && props.onOpenBot?.(bot, computer)}
          />
        ) : null}
        <BottomDrawer
          visible={props.visible && !importing && !receiving && picking === null}
          interactive={!askingToDiscard}
          dismissible={!creating && !typed}
          onDismissBlocked={creating ? undefined : leave}
          onClose={props.onClose}
          onAfterClose={props.onAfterClose}
        >
          <MobileBotFormHeader
            title={t('bots.new.title', 'New bot')}
            subtitle={
              seed?.origin ??
              (choosesComputer
                ? undefined
                : t('bots.new.runsOnHost', 'Runs on {{host}}', { host: computer?.label ?? '' }))
            }
            leading={{
              label: t('common.cancel', 'Cancel'),
              onPress: leave,
              disabled: creating
            }}
            trailing={{
              label: t('bots.new.create', 'Create'),
              onPress: () => void create(),
              disabled: !ready,
              busy: creating
            }}
          />
          <View style={styles.picture}>{pictureView}</View>
          <ListGroup>
            <TextField
              key="name"
              value={name}
              onChangeText={setTypedName}
              label={proposal ? t('bots.picture.nameLabel', 'Bot name') : undefined}
              accessibilityLabel={t('bots.picture.nameLabel', 'Bot name')}
              placeholder={t('bots.new.namePlaceholder', 'Name your bot')}
              maxLength={BOT_NAME_MAX_LENGTH}
              autoFocus={!proposal && !trimmed}
              editable={!creating}
              autoCorrect={false}
              returnKeyType="done"
              onSubmitEditing={() => void create()}
              style={groupFieldStyles.line}
            />
            {proposal ? null : (
              <MessageBox
                key="purpose"
                value={purpose}
                onChangeText={(text) => {
                  setPurpose(text)
                  setPurposeRefusedBy(null)
                }}
                editable={!creating}
                maxLength={BOT_PURPOSE_MAX_LENGTH}
                placeholder={t('bots.new.purposePlaceholder', 'Who it is and what it does')}
                accessibilityLabel={t('bots.new.purposeLabel', 'Identity')}
                style={groupFieldStyles.lines}
              />
            )}
            {pickerRows}
          </ListGroup>
          {pickerNote}
          <NewBotAskedAgentNote seed={seed} picked={picked} answer={answer} on={computer?.label} />
          {proposal?.worktrees?.length ? (
            <SettingsNote>
              {t('bots.new.takesOverList', 'Takes over {{names}}. Their agents keep running.', {
                names: proposal.worktrees.map((entry) => entry.name).join(', ')
              })}
            </SettingsNote>
          ) : null}
          <NewBotPurposeUpdateNotice computer={computer} refusedBy={purposeRefusedBy} />
          {error ? <SettingsNote error>{error}</SettingsNote> : null}
          {seed ? null : (
            <MobileNewBotSources
              creating={creating}
              template={template}
              importRead={importRead}
              onTemplate={() => pick('template')}
              onRemove={removeTemplate}
              onImport={() => {
                setError(null)
                setImporting(true)
              }}
              onReceive={props.onOpenBot ? () => setReceiving(true) : undefined}
            />
          )}
        </BottomDrawer>
        <ConfirmModal
          visible={props.visible && askingToDiscard}
          title={t('automations.mobile.discardChangesTitle', 'Discard changes?')}
          message={t('bots.new.title', 'New bot')}
          confirmLabel={t('automations.mobile.discard', 'Discard')}
          cancelLabel={t('automations.mobile.keepEditing', 'Keep editing')}
          destructive
          onConfirm={props.onClose}
          onCancel={() => setAskingToDiscard(false)}
        />
      </BottomDrawerModalHost>
    </MobileAgentHostContext.Provider>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  picture: { alignItems: 'center', paddingTop: spacing.sm, paddingBottom: spacing.lg }
}))
