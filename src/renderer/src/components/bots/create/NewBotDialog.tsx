// @protected-copy scope=file
// Its copy is fixed: a bot from someone else's link is made here, on the security surface.
import React, { useImperativeHandle, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { toast } from 'sonner'
import { useManageProjectsSettingsAction } from '@/components/new-workspace/type-ahead/manage-settings-navigation'
import { useBotDialogLeaveGuards } from './use-bot-dialog-leave-guards'
import {
  AddRemoteHostDialog,
  type AddRemoteHostMode
} from '@/components/sidebar/host-admission/ssh/AddRemoteHostDialog'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { useHostBots } from '@/lib/bot-catalog'
import { handleScreenFormSubmitKey } from '@/lib/keyboard/screen-submit-shortcut'
import { BOT_NAME_MAX_LENGTH, botCreateProjectBindingParams, type Bot } from '#shared/bot-types'
import { botCreateErrorMessage } from '../core/bot-presentation'
import { useBotNameError } from './use-bot-name-error'
import { BotRunsOnPicker } from '../chats/BotRunsOnPicker'
import { BotNameSuggestion, NewBotDialogFooter, NewBotTopBand } from './NewBotDialogFooter'
import { BotImportNudge } from './BotImportNudge'
import { openCreatedBot } from './bot-create-open'
import { NewBotPictureButton } from '../avatars/NewBotPictureButton'
import { useNewBotHostLooks, useNewBotPicture } from '../avatars/use-new-bot-picture'
import { followedByPicture, useNewBotDialogPicture } from '../avatars/use-new-bot-generate-face'
import { useNewBotAgentMenu } from '../settings-view/use-bot-agent-choices'
import { useBotOfferHostChoice } from '../requests/use-bot-offer-host-choice'
import { useBotAgentSetup } from '../settings-view/use-bot-agent-setup'
import { botAgentChoices } from '../../../../../shared/bots/settings/bot-agent-choices'
import { proposalCreateParams } from '../../../../../shared/bots/create/bot-proposal'
import { BOTS_TEMPLATES_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import { useBotHostHas } from '@/lib/bot-host-status'
import { DEFAULT_BOT_AVATAR_COLOR } from '../../../../../shared/bots/avatars/bot-avatar-color'
import { botTemplate, type BotTemplateSkill } from '../../../../../shared/bots/create/bot-templates'
import { botTemplateWord } from '../../../../../shared/bots/create/bot-template-text'
import { NewBotTemplateParts } from './NewBotTemplateParts'
import { NewBotProposalFields, NewBotTakesOver } from './NewBotProposalFields'
import { NewBotPurposeField } from './NewBotPurposeField'
import { BARE_HEADING_CLASS } from './new-bot-bare-fields'
import { openBotTemplates } from '../templates/bot-templates-open'
import { pictureTintFor } from '@/lib/bots/avatars/avatar-picture-tint'
import {
  canonicalDraft,
  draftOf,
  editedProposal,
  hasUnsavedNewBotDraft,
  identityTooLong,
  shownDraft,
  shownTemplateIdentity
} from './new-bot-draft'
import { botShareErrorMessage } from '../sharing/bot-share-error-copy'
import {
  createNewBotFromShare,
  freeBotName,
  sharedLook,
  sharedMascot,
  sharedPicturePng
} from '../sharing/new-bot-from-share'
import {
  BotHostedAddProjectDialog,
  BotProjectPicker,
  useNewBotProjectField
} from '../workspaces/BotProjectPicker'
import { useBotDialogNameRef, type BotDialogDismissRef } from './bot-dialog-layout'
import { NewBotDialogShell, useNewBotFocusReturn } from './NewBotDialogShell'
import type { NewBotDialogProps } from './new-bot-dialog-types'
import { useShareOrigin } from '../sharing/NewBotFromShareParts'

export const NewBotDialog = NewBotDialogBody
export function NewBotDialogBody({
  dismissRef,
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
  onTemplates = openBotTemplates,
  hosts,
  offerHostId,
  fromShare,
  offerAcceptance
}: NewBotDialogProps & { dismissRef?: BotDialogDismissRef }): React.JSX.Element {
  const t = useTranslate()
  const nameRef = useBotDialogNameRef(Boolean(dismissRef))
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
  const runnable =
    agentAskedBy || (offerAcceptance && initialSetup)
      ? botAgentChoices(menu.model, undefined, true)
      : undefined
  const agentSetup = useBotAgentSetup(menu, hostId, initialSetup, fromShare && 'ask', runnable)
  const [creating, setCreating] = useState(false)
  const createInFlight = useRef(false)
  const [submitted, setSubmitted] = useState(false)
  const trimmedName = name.trim()
  const { markCreated, onCloseAutoFocus } = useNewBotFocusReturn(returnFocusTo)
  const picture = useNewBotPicture(
    useNewBotHostLooks(hostId),
    fromShare ? sharedMascot(fromShare.review) : proposal?.mascot,
    fromShare && sharedPicturePng(fromShare.review),
    fromShare && sharedLook(fromShare.review)
  )
  const { intake, face } = useNewBotDialogPicture(picture, creating)
  const shownIdentity = shownTemplateIdentity(proposal, t)
  const purposeTooLong = identityTooLong(proposal, draft, t)
  const nameField = useBotNameError(hostId, trimmedName, submitted)
  // From Bot templates itself (Blank bot), the row would only lead back to it.
  const fromTemplates = useAppStoreKey('activeModal', (m) => m === 'bot-templates')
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
    nameField.clear()
    setName(fromShare ? null : (proposal?.name ?? ''))
    setAddHostMode(null)
    projectField.reset()
    setDraft(draftOf(proposal, initialPurpose))
    agentSetup.reset()
    picture.reset()
    intake.dismiss()
    face.reset()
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
    if (!createInFlight.current) {
      if (next) {
        onOpenChange(true)
      } else {
        close()
      }
    }
  }

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (createInFlight.current || hostChoice.busy) {
      return
    }
    if (!trimmedName || purposeTooLong || blocked || !menu.choices.length || intake.reading) {
      flushSync(() => setSubmitted(true))
      formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
      return
    }
    if (projectField.projectIds.length > 1 && !projectField.multiSupported) {
      toast.error(
        t(
          'bots.new.multiProjectUnsupported',
          'This computer’s Orca is too old to bind several Projects. Update Orca there, or pick one Project.'
        )
      )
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
            { name: trimmedName, setup, intent, projectIds: projectField.projectIds },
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
            ...botCreateProjectBindingParams(projectField.projectIds),
            ...(takingOver ? { takingOver } : {})
          }).then((created) => created && picture.saveUpload(created))
        )
      }
    } catch (error) {
      createInFlight.current = false
      setCreating(false)
      if (nameField.report(error)) {
        nameRef.current?.focus()
        return
      }
      toast.error(
        fromShare ? botShareErrorMessage(error) : botCreateErrorMessage(error, made?.purpose, label)
      )
      return
    }
    createInFlight.current = false
    setCreating(false)
    if (!bot) {
      return
    }
    // Closes once the bot exists, as a new workspace's composer does; its page opens next and shows
    // its agent starting.
    markCreated()
    close(bot)
    void openCreatedBot(bot, offer.reveal(bot)).then((opened) => {
      if (opened || takingOver) {
        onCreated?.(bot)
      }
    })
  }

  const shownOrigin = useShareOrigin(fromShare) ?? origin
  const pictureButton = { picture, intake, submitted, generate: face, disabled: creating }
  const showTemplateLink = !proposal && !fromShare && !fromTemplates && !name && !draft.purpose
  const band = picture.shownUpload
    ? pictureTintFor(picture.shownUpload)
    : (picture.color ?? DEFAULT_BOT_AVATAR_COLOR)

  useImperativeHandle(dismissRef, () => ({
    dismiss: () => handleOpenChange(false),
    hasUnsavedDraft: hasUnsavedFormDraft
  }))
  const body = (
    <>
      <NewBotTopBand band={band} />
      <DialogHeader>
        <DialogTitle>{t('bots.new.title', 'New bot')}</DialogTitle>
        {shownOrigin ? <DialogDescription>{shownOrigin}</DialogDescription> : null}
      </DialogHeader>
      <form
        ref={formRef}
        tabIndex={-1}
        className="flex min-h-0 flex-col gap-4 outline-none"
        onSubmit={(event) => void handleSubmit(event)}
        onKeyDown={handleScreenFormSubmitKey}
      >
        <div className="-mx-5 -mt-1 min-h-0 space-y-4 overflow-x-hidden overflow-y-auto px-5 pt-1 scrollbar-sleek">
          {onImport && hostChoice.host.own ? (
            <BotImportNudge open={open} onImport={() => leaveDialog(onImport)} />
          ) : null}
          <div className="space-y-3 pt-1">
            <NewBotPictureButton {...pictureButton} onLeaveForSettings={leaveDialog}>
              <ImeInput
                ref={nameRef}
                data-bot-dialog-name=""
                className={cn(
                  BARE_HEADING_CLASS,
                  'aria-invalid:px-2 aria-invalid:ring-1 aria-invalid:ring-destructive aria-invalid:outline-destructive'
                )}
                aria-label={t('bots.new.name', 'Name')}
                {...nameField.props}
                autoComplete="off"
                spellCheck={false}
                value={name}
                maxLength={BOT_NAME_MAX_LENGTH}
                placeholder={t('bots.new.name', 'Name')}
                onChange={(event) => setName(event.target.value)}
              />
              {nameField.hint}
              {nameField.taken ? (
                <BotNameSuggestion
                  name={freeBotName(trimmedName, [{ name: trimmedName }, ...hostBots])}
                  onUse={setName}
                />
              ) : null}
            </NewBotPictureButton>
            {fromShare ? null : (
              <NewBotPurposeField
                value={shown.purpose}
                prefilled={shownIdentity}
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
        </div>
        <NewBotDialogFooter
          onTemplateBack={fromTemplates ? () => handleOpenChange(false) : undefined}
          onTemplate={showTemplateLink ? () => leaveDialog(onTemplates) : undefined}
          shareSource={fromShare}
          onShareBack={fromShare ? () => confirmIfIdle(fromShare.onBack) : undefined}
          creating={creating}
          hostBusy={hostChoice.busy}
        />
      </form>
    </>
  )
  const dialogs = (
    <>
      {addHostMode ? (
        <AddRemoteHostDialog mode={addHostMode} onOpenChange={setAddHostMode} />
      ) : null}
      <BotHostedAddProjectDialog field={projectField} />
    </>
  )
  return (
    <NewBotDialogShell
      embedded={Boolean(dismissRef)}
      open={open}
      onOpenChange={handleOpenChange}
      hasUnsavedDraft={hasUnsavedFormDraft}
      shared={Boolean(fromShare)}
      wide={Boolean(proposal && !template)}
      described={Boolean(shownOrigin)}
      initialFocus={template || fromShare ? formRef : nameRef}
      onCloseAutoFocus={onCloseAutoFocus}
      dialogs={dialogs}
    >
      {body}
    </NewBotDialogShell>
  )
}
