// @protected-copy scope=file
// Its copy is fixed: a bot from someone else's link is made here, on the security surface.
import React, { useId, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useManageProjectsSettingsAction } from '@/components/new-workspace/type-ahead/manage-settings-navigation'
import { useBotDialogLeaveGuards } from './use-bot-dialog-leave-guards'
import {
  AddRemoteHostDialog,
  type AddRemoteHostMode
} from '@/components/sidebar/host-admission/ssh/AddRemoteHostDialog'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { Dialog } from '@/components/ui/dialog'
import { NewBotDialogForm } from './NewBotDialogForm'
import { NewBotDialogFooter } from './NewBotDialogFooter'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { useHostBots } from '@/lib/bot-catalog'
import { BOT_NAME_MAX_LENGTH, type Bot } from '../../../../shared/bot-types'
import { botCreateErrorMessage } from './bot-presentation'
import { BotRunsOnPicker } from './BotRunsOnPicker'
import { BotImportNudge } from './BotImportNudge'
import { openCreatedBot } from './bot-create-open'
import { NewBotPictureButton } from './NewBotPictureButton'
import { useNewBotHostLooks, useNewBotPicture } from './use-new-bot-picture'
import { followedByPicture, useNewBotDialogPicture } from './use-new-bot-generate-face'
import { useNewBotAgentMenu } from './use-bot-agent-choices'
import { useBotOfferHostChoice } from './use-bot-offer-host-choice'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { useBotAgentSetup } from './use-bot-agent-setup'
import { botAgentChoices } from '../../../../shared/bots/bot-agent-choices'
import { proposalCreateParams } from '../../../../shared/bots/bot-proposal'
import { BOTS_TEMPLATES_RUNTIME_CAPABILITY } from '../../../../shared/bot-runtime-capabilities'
import { useBotHostHas } from '@/lib/bot-host-status'
import { botTemplate, type BotTemplateSkill } from '../../../../shared/bots/bot-templates'
import { botTemplateWord } from '../../../../shared/bots/bot-template-text'
import { NewBotTemplateParts } from './NewBotTemplateParts'
import { NewBotProposalFields, NewBotTakesOver } from './NewBotProposalFields'
import { NewBotPurposeField } from './NewBotPurposeField'
import { openBotTemplates } from './templates/bot-templates-open'
import {
  canonicalDraft,
  draftOf,
  editedProposal,
  hasUnsavedNewBotDraft,
  identityTooLong,
  shownDraft,
  shownTemplateIdentity
} from './new-bot-draft'
import { botShareErrorMessage } from './sharing/bot-share-error-copy'
import {
  createNewBotFromShare,
  freeBotName,
  sharedLook,
  sharedMascot,
  sharedPicturePng
} from './sharing/new-bot-from-share'
import {
  BotHostedAddProjectDialog,
  BotProjectPicker,
  useNewBotProjectField
} from './BotProjectPicker'
import type { NewBotDialogProps } from './new-bot-dialog-types'

export function NewBotDialog({
  open,
  onOpenChange,
  onCreated,
  initialName,
  initialPurpose,
  initialSetup,
  initialProjectId,
  agentAskedBy,
  takingOver,
  proposal,
  origin,
  returnFocusTo,
  onImport,
  hosts,
  offerHostId,
  fromShare,
  offerAcceptance
}: NewBotDialogProps): React.JSX.Element {
  const t = useTranslate()
  const nameId = useId()
  const nameErrorId = useId()
  const nameRef = useRef<HTMLInputElement>(null)
  const formRef = useRef<HTMLFormElement>(null)
  // A link's name is only suggested until the owner types one: free on the picked computer.
  const [typedName, setName] = useState<string | null>(
    fromShare ? null : (proposal?.name ?? initialName ?? '')
  )
  const [addHostMode, setAddHostMode] = useState<AddRemoteHostMode | null>(null)
  const [draft, setDraft] = useState(() => draftOf(proposal, initialPurpose))
  const shown = shownDraft(proposal, draft, t)
  const keepDraft = (next: typeof draft): void => setDraft(canonicalDraft(proposal, next, t))
  const offer = useBotOfferHostChoice(open, hosts, offerHostId, offerAcceptance, proposal)
  const { hostChoice, create } = offer
  const { hostId, blocked, label } = hostChoice.host
  const hostBots = useHostBots(hostId)
  const name = typedName ?? (fromShare ? freeBotName(fromShare.review.bot.name, hostBots) : '')
  const menu = useNewBotAgentMenu(hostId, open)
  // A bot from someone else's link starts on Ask, whatever the owner's chats do.
  const runnable = agentAskedBy ? botAgentChoices(menu.model, undefined, true) : undefined
  const agentSetup = useBotAgentSetup(menu, hostId, initialSetup, fromShare && 'ask', runnable)
  const [creating, setCreating] = useState(false)
  const [failure, setFailure] = useState<{
    hostId: typeof hostId
    takenName: string | null
    message: string
  } | null>(null)
  const createInFlight = useRef(false)
  const [submitted, setSubmitted] = useState(false)
  const trimmedName = name.trim()
  const createdBot = useRef(false)
  const picture = useNewBotPicture(
    useNewBotHostLooks(hostId),
    fromShare ? sharedMascot(fromShare.review) : proposal?.mascot,
    fromShare && sharedPicturePng(fromShare.review),
    fromShare && sharedLook(fromShare.review)
  )
  const { intake, face } = useNewBotDialogPicture(picture, creating)
  const shownIdentity = shownTemplateIdentity(proposal, t)
  const purposeTooLong = identityTooLong(proposal, draft, t)
  // A catalog refresh can change a shared bot's suggested name without an input event.
  const nameChanged = failure?.takenName && failure.takenName !== trimmedName
  if (failure && (failure.hostId !== hostId || nameChanged)) {
    setFailure(null)
  }
  const nameError =
    submitted && !trimmedName
      ? t('bots.new.validation.addName', 'Add a name')
      : failure?.takenName && failure.message
  // From Bot templates itself (Blank bot), the row would only lead back to it.
  const fromTemplates = useAppStoreKey(
    'activeModal',
    (activeModal) => activeModal === 'bot-templates'
  )
  // From a template: what it comes with, its skills kept unless switched off; an older host takes the seed only.
  const template = botTemplate(proposal?.templateId)
  const templatePackages = useBotHostHas(hostId, BOTS_TEMPLATES_RUNTIME_CAPABILITY)
  const [kept, setKept] = useState<ReadonlySet<BotTemplateSkill>>(
    () => new Set(template?.skills ?? [])
  )

  const projectField = useNewBotProjectField(
    hostId,
    initialProjectId,
    offerAcceptance?.sourceHostId,
    nameRef
  )

  const hasUnsavedFormDraft = hasUnsavedNewBotDraft(
    {
      typedName,
      draft,
      setupDirty:
        picture.dirty ||
        agentSetup.dirty ||
        projectField.dirty ||
        Boolean(hostChoice.dirty) ||
        intake.reading,
      skills: kept
    },
    { proposal, fromShare: fromShare !== undefined, initialName, initialPurpose }
  )
  const hasUnsavedDraft = hasUnsavedFormDraft || Boolean(fromShare && fromShare.toolIds.length > 0)

  const close = (made?: Bot): void => {
    setSubmitted(false)
    setFailure(null)
    setName(fromShare ? null : (proposal?.name ?? initialName ?? ''))
    setAddHostMode(null)
    projectField.reset()
    setKept(new Set(template?.skills ?? []))
    setDraft(draftOf(proposal, initialPurpose))
    agentSetup.reset()
    intake.dismiss()
    face.reset()
    // Clearing the generator's description edits the picture draft.
    picture.reset()
    hostChoice.reset()
    onOpenChange(false, made)
  }
  const { handleManageHosts, confirmIfIdle, leaveDialog } = useBotDialogLeaveGuards({
    createInFlight,
    hasUnsavedManageHostsDraft: hasUnsavedDraft,
    hasUnsavedInDialogDraft: hasUnsavedFormDraft,
    close
  })
  const handleManageProjects = useManageProjectsSettingsAction(hasUnsavedDraft, close)
  const handleOpenChange = (next: boolean): void => {
    if (next) {
      onOpenChange(true)
    } else {
      confirmIfIdle(close)
    }
  }

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (createInFlight.current || hostChoice.busy) {
      return
    }
    setFailure(null)
    if (!trimmedName || purposeTooLong || blocked || !menu.choices.length || intake.reading) {
      flushSync(() => setSubmitted(true))
      formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
      return
    }
    createInFlight.current = true
    setCreating(true)
    const follow = followedByPicture(face, { hostId, name: trimmedName })
    const made = fromShare ? null : editedProposal(proposal, draft, trimmedName, t)
    let bot: Bot | null
    try {
      if (fromShare) {
        const { setup, intent } = agentSetup
        bot = await follow(
          createNewBotFromShare(
            fromShare,
            hostId,
            { name: trimmedName, setup, intent, projectId: projectField.projectId },
            picture
          )
        )
      } else {
        bot = await follow(
          create(hostId, {
            ...(made
              ? proposalCreateParams(
                  offer.here ? made : { ...made, worktrees: undefined },
                  agentSetup.setup.agent,
                  {
                    templatePackages,
                    skills: [...kept],
                    templateNameShown: template ? botTemplateWord(template, 'name', t) : undefined
                  }
                )
              : { name: trimmedName }),
            ...agentSetup.setup,
            launch: agentSetup.setup.launch,
            avatar: picture.avatar,
            avatarColor: picture.avatarColor,
            avatarOutfit: picture.avatarOutfit,
            ...(projectField.projectId ? { projectId: projectField.projectId } : {}),
            ...(takingOver ? { takingOver } : {})
          }).then((created) => created && picture.saveUpload(created))
        )
      }
    } catch (error) {
      createInFlight.current = false
      const nameTaken = error instanceof Error && error.message === 'bot_name_taken'
      flushSync(() => {
        setCreating(false)
        setFailure({
          hostId,
          takenName: nameTaken ? trimmedName : null,
          message: fromShare
            ? botShareErrorMessage(error)
            : botCreateErrorMessage(error, made?.purpose, label)
        })
      })
      ;(nameTaken ? nameRef : formRef).current?.focus()
      return
    }
    createInFlight.current = false
    setCreating(false)
    if (!bot) {
      return
    }
    // Closes once the bot exists, as a new workspace's composer does; its page opens next and shows
    // its agent starting.
    createdBot.current = true
    close(bot)
    void openCreatedBot(bot, offer.reveal(bot)).then((opened) => {
      if (opened || takingOver) {
        onCreated?.(bot)
      }
    })
  }

  const pictureButton = { picture, intake, submitted, generate: face, disabled: creating }
  const showTemplateLink = !proposal && !fromShare && !fromTemplates && !takingOver && !hosts
  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <NewBotDialogForm
        initialFocusRef={template || fromShare ? formRef : nameRef}
        formRef={formRef}
        onCloseAutoFocus={(event) => {
          if (createdBot.current) {
            // The new bot's composer takes focus.
            createdBot.current = false
            event.preventDefault()
          } else if (returnFocusTo?.current) {
            event.preventDefault()
            returnFocusTo.current.focus()
          }
        }}
        origin={origin}
        fromShare={fromShare}
        picture={picture}
        wide={Boolean(proposal && !template)}
        creating={creating}
        error={failure?.takenName === null ? failure.message : undefined}
        onChange={() => {
          if (failure?.takenName === null) {
            setFailure(null)
          }
        }}
        onSubmit={handleSubmit}
        footer={
          <NewBotDialogFooter
            onTemplate={showTemplateLink ? () => leaveDialog(openBotTemplates) : undefined}
            shareSource={fromShare}
            onShareBack={fromShare ? () => confirmIfIdle(fromShare.onBack) : undefined}
            creating={creating}
            hostBusy={hostChoice.busy}
          />
        }
      >
        {onImport && hostId === LOCAL_EXECUTION_HOST_ID ? (
          <BotImportNudge open={open} onImport={() => leaveDialog(onImport)} />
        ) : null}
        <div className="space-y-3 pt-1">
          <NewBotPictureButton {...pictureButton} onLeaveForSettings={leaveDialog}>
            <Label variant="settings" htmlFor={nameId} className="mb-1">
              {t('bots.new.name', 'Name')}
            </Label>
            <Input
              ref={nameRef}
              id={nameId}
              variant="name"
              aria-label={t('bots.new.name', 'Name')}
              aria-required
              aria-invalid={nameError ? true : undefined}
              aria-describedby={nameError ? nameErrorId : undefined}
              autoComplete="off"
              spellCheck={false}
              value={name}
              maxLength={BOT_NAME_MAX_LENGTH}
              placeholder={t('bots.new.namePlaceholder', 'Name your bot')}
              onChange={(event) => setName(event.target.value)}
            />
            {nameError ? (
              <p id={nameErrorId} role="alert" className="mt-1 text-xs text-destructive">
                {nameError}
              </p>
            ) : null}
          </NewBotPictureButton>
          {fromShare ? null : (
            <NewBotPurposeField
              value={shown.purpose}
              prefilled={shownIdentity}
              optional={!proposal}
              tooLong={submitted && purposeTooLong}
              sentLength={editedProposal(proposal, draft, trimmedName, t)?.purpose.length ?? 0}
              onChange={(purpose) => keepDraft({ ...draft, purpose })}
            />
          )}
        </div>
        <BotRunsOnPicker
          hostChoice={hostChoice}
          setup={agentSetup.setup}
          model={menu.model}
          choices={menu.choices}
          onSetupChange={agentSetup.setSetup}
          keptPermission={agentSetup.intent}
          chatDefault={agentSetup.chatDefault}
          onAddHost={hosts || offerAcceptance ? undefined : setAddHostMode}
          onManageHosts={handleManageHosts}
          onLeaveForSettings={leaveDialog}
          disabled={creating}
          showSubmitFeedback={submitted}
          agentAsked={
            agentAskedBy && initialSetup && agentSetup.initial
              ? { by: agentAskedBy, agent: initialSetup.agent, on: agentSetup.initial }
              : undefined
          }
        />
        <BotProjectPicker
          hostId={hostId}
          field={projectField}
          onManageProjects={handleManageProjects}
          disabled={creating}
        />
        <NewBotTakesOver worktrees={offer.omitted} staysBehind />
        {template ? <NewBotTakesOver worktrees={offer.worktrees} /> : null}
        {template ? (
          <NewBotTemplateParts
            template={template}
            packages={templatePackages}
            hostLabel={submitted && blocked ? undefined : label}
            kept={kept}
            onKeptChange={(skill, on) =>
              setKept(new Set(on ? [...kept, skill] : [...kept].filter((s) => s !== skill)))
            }
          />
        ) : proposal ? (
          <div className="border-t border-border pt-4">
            <NewBotProposalFields
              draft={shown}
              worktrees={offer.worktrees}
              onChange={(fields) => keepDraft({ ...draft, ...fields })}
            />
          </div>
        ) : null}
      </NewBotDialogForm>
      {addHostMode ? (
        <AddRemoteHostDialog mode={addHostMode} onOpenChange={setAddHostMode} />
      ) : null}
      <BotHostedAddProjectDialog field={projectField} />
    </Dialog>
  )
}
