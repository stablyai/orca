// @protected-copy scope=file
// Its copy is fixed: a bot from someone else's link is made here, on the security surface.
import React, { useId, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { toast } from 'sonner'
import { useManageProjectsSettingsAction } from '@/components/new-workspace/type-ahead/manage-settings-navigation'
import { useBotDialogLeaveGuards } from './use-bot-dialog-leave-guards'
import {
  AddRemoteHostDialog,
  type AddRemoteHostMode
} from '@/components/sidebar/host-admission/ssh/AddRemoteHostDialog'
import { useAppStore } from '@/store'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { useHostBots } from '@/lib/bot-catalog'
import { handleScreenFormSubmitKey } from '@/lib/keyboard/screen-submit-shortcut'
import { BOT_NAME_MAX_LENGTH, type Bot } from '../../../../shared/bot-types'
import { botCreateErrorMessage } from './bot-presentation'
import { BotRunsOnPicker } from './BotRunsOnPicker'
import { NewBotDialogFooter } from './NewBotDialogFooter'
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
import { NewBotProposalSection } from './NewBotProposalSection'
import { NewBotPictureBand } from './NewBotPictureBand'
import { NewBotPurposeField } from './NewBotPurposeField'
import { BARE_HEADING_CLASS, FIELD_ERROR, keyboardNavMarkerHandlers } from './new-bot-bare-fields'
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
import { useShareOrigin } from './sharing/NewBotFromShareParts'
import { useCloudBotNewBot } from '../cloud-bots/use-cloud-bot-new-bot'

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
  const nameInvalid = submitted && !trimmedName
  // From Bot templates itself (Blank bot), the row would only lead back to it.
  const fromTemplates = useAppStore((state) => state.activeModal === 'bot-templates')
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
  // Orca Cloud, offered for a plain new bot only, draws its own Computer and Agent (BotRunsOnPicker) and has
  // no bound project, template parts or proposal fields yet; a multi-repo project makes it unavailable.
  const cloudEligible = !fromShare && !takingOver && !hosts && !proposal?.worktrees
  const cloud = useCloudBotNewBot(open, cloudEligible, projectField.projectId)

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
    setName(fromShare ? null : (proposal?.name ?? ''))
    setAddHostMode(null)
    projectField.reset()
    setDraft(draftOf(proposal, initialPurpose))
    agentSetup.reset()
    cloud.reset()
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
    // The computer's connection doesn't hold an Orca Cloud bot.
    if (createInFlight.current || (hostChoice.busy && !cloud.active)) {
      return
    }
    // Orca Cloud's fields hold Create until ready; the name and picture are checked here too.
    const invalid = cloud.active
      ? !cloud.canCreate({ busy: false, name: trimmedName, readingPicture: intake.reading })
      : !trimmedName || purposeTooLong || blocked || !menu.choices.length || intake.reading
    if (invalid) {
      flushSync(() => setSubmitted(true))
      formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
      return
    }
    createInFlight.current = true
    if (cloud.active) {
      await cloud.create(trimmedName, draft.purpose.trim(), setCreating, close).finally(() => {
        createInFlight.current = false
      })
      return
    }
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
      setCreating(false)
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
    createdBot.current = true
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

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        size="form"
        // Running someone else's instructions: a plugin theme never restyles it.
        surface={fromShare ? 'security' : undefined}
        showCloseButton
        className={cn(
          'max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] grid-rows-[auto_minmax(0,1fr)] overflow-hidden',
          proposal && !template && 'max-w-xl sm:max-w-xl'
        )}
        // Only a proposal's origin describes it; without one there is no description to point at.
        {...(shownOrigin ? {} : { 'aria-describedby': undefined })}
        {...keyboardNavMarkerHandlers}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          ;(template || fromShare ? formRef : nameRef).current?.focus()
        }}
        onCloseAutoFocus={(event) => {
          // The new bot's page is opening and its composer takes focus; the New bot button must not.
          if (createdBot.current) {
            createdBot.current = false
            event.preventDefault()
          } else if (returnFocusTo?.current) {
            event.preventDefault()
            returnFocusTo.current.focus()
          }
        }}
      >
        <NewBotPictureBand picture={picture} />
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
            {onImport && hostId === LOCAL_EXECUTION_HOST_ID && !cloud.active ? (
              <BotImportNudge open={open} onImport={() => leaveDialog(onImport)} />
            ) : null}
            <div className="space-y-3 pt-1">
              <NewBotPictureButton {...pictureButton} onLeaveForSettings={leaveDialog}>
                <ImeInput
                  ref={nameRef}
                  className={cn(
                    BARE_HEADING_CLASS,
                    'aria-invalid:px-2 aria-invalid:ring-1 aria-invalid:ring-destructive aria-invalid:outline-destructive'
                  )}
                  aria-label={t('bots.new.name', 'Name')}
                  aria-invalid={nameInvalid || undefined}
                  aria-describedby={nameInvalid ? nameErrorId : undefined}
                  autoComplete="off"
                  spellCheck={false}
                  value={name}
                  maxLength={BOT_NAME_MAX_LENGTH}
                  placeholder={t('bots.new.name', 'Name')}
                  onChange={(event) => setName(event.target.value)}
                />
                {nameInvalid ? (
                  <p id={nameErrorId} role="alert" className={FIELD_ERROR}>
                    {t('bots.new.validation.addName', 'Add a name')}
                  </p>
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
              disabled={creating}
              cloud={cloud}
              showSubmitFeedback={submitted}
              agentAsked={
                agentAskedBy && initialSetup && agentSetup.initial
                  ? { by: agentAskedBy, agent: initialSetup.agent, on: agentSetup.initial }
                  : undefined
              }
            />
            {cloud.active ? null : (
              <BotProjectPicker
                hostId={hostId}
                field={projectField}
                onManageProjects={handleManageProjects}
                disabled={creating}
              />
            )}
            {cloud.active ? null : (
              <NewBotProposalSection
                template={template}
                templatePackages={templatePackages}
                hostLabel={submitted && blocked ? undefined : label}
                kept={kept}
                onKeptChange={setKept}
                proposal={proposal}
                offer={offer}
                draft={shown}
                onDraftChange={(fields) => keepDraft({ ...draft, ...fields })}
              />
            )}
          </div>
          <NewBotDialogFooter
            onTemplate={showTemplateLink ? () => leaveDialog(openBotTemplates) : undefined}
            shareSource={fromShare}
            onShareBack={fromShare ? () => confirmIfIdle(fromShare.onBack) : undefined}
            creating={creating}
            hostBusy={cloud.active ? !cloud.form.ready : hostChoice.busy}
          />
        </form>
      </DialogContent>
      {addHostMode ? (
        <AddRemoteHostDialog mode={addHostMode} onOpenChange={setAddHostMode} />
      ) : null}
      <BotHostedAddProjectDialog field={projectField} />
    </Dialog>
  )
}
