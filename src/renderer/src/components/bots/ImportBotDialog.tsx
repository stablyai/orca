// Import from another app: pick a bot OpenClaw, Hermes or OpenBot keeps on this computer, or an export the
// old bot made, and create the Orca bot whose first turn brings it over. One row: picture and name.
import React, { useId, useRef, useState } from 'react'
import { ArrowLeft, FolderInput } from 'lucide-react'
import { toast } from 'sonner'
import { useConfirmDiscardDraftAction } from '@/components/new-workspace/type-ahead/manage-settings-navigation'
import { useBotDialogLeaveGuards } from './use-bot-dialog-leave-guards'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { handleScreenFormSubmitKey } from '@/lib/keyboard/screen-submit-shortcut'
import { useTranslate } from '@/i18n/use-translate'
import { createBot, openBotHomeTab, useHostBots } from '@/lib/bot-catalog'
import { BOT_NAME_MAX_LENGTH, type Bot } from '../../../../shared/bot-types'
import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'
import {
  BOT_IMPORT_APP_LABELS,
  botNameFromExportFolder,
  type BotImportCandidate,
  type BotImportSource
} from '../../../../shared/bots/bot-import'
import { BotCreateButton } from './BotCreateButton'
import { BotAvatar } from './BotAvatar'
import { botErrorMessage } from './bot-presentation'
import { BotNameSuggestion, takeSuggestionOnTab } from './BotNameSuggestion'
import { BotRunsOnPicker } from './BotRunsOnPicker'
import { openCreatedBot } from './bot-create-open'
import { useBotImportSources } from './bot-import-sources'
import {
  exportImportPaths,
  ImportBotExportFields,
  type ImportBotExport
} from './ImportBotExportFields'
import { importPickKey, ImportBotSourceTitle } from './ImportBotSourceTitle'
import { NewBotPictureButton } from './NewBotPictureButton'
import { useBotAgentMenu } from './use-bot-agent-choices'
import { useBotCreateHost } from './bot-create-hosts'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { useBotAgentSetup } from './use-bot-agent-setup'
import { useNewBotHostLooks, useNewBotPicture } from './use-new-bot-picture'
import { followedByPicture, useNewBotDialogPicture } from './use-new-bot-generate-face'

export type ImportPick = { source: BotImportSource; bot: BotImportCandidate }

const NO_EXPORT: ImportBotExport = { folder: null, files: [], reply: '' }

export function ImportBotDialog({
  open,
  onOpenChange,
  onCreated
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated?: (bot: Bot) => void
}): React.JSX.Element {
  const t = useTranslate()
  const nameId = useId()
  const nameRef = useRef<HTMLInputElement>(null)
  const hostChoice = useBotCreateHost(open)
  const { hostId, blocked } = hostChoice.host
  const read = useBotImportSources(open, hostId)
  const [picked, setPicked] = useState<ImportPick | null>(null)
  // With bots found, the owner can still bring over an export instead.
  const [fromExport, setFromExport] = useState(false)
  const [exported, setExported] = useState<ImportBotExport>(NO_EXPORT)
  // Follows the picked bot until the owner types one.
  const [typedName, setTypedName] = useState<string | null>(null)
  const menu = useBotAgentMenu(hostId, open)
  const { choices } = menu
  const agentSetup = useBotAgentSetup(menu, hostId)
  const picture = useNewBotPicture(useNewBotHostLooks(hostId))
  const [creating, setCreating] = useState(false)
  const createInFlight = useRef(false)
  const openingChat = useRef(false)
  // Kept by the dialog, not its picture button, so a run outlives the popover; only dismissing the dialog
  // ends it.
  const { intake, face } = useNewBotDialogPicture(picture, creating)

  const picks =
    read.status === 'ready'
      ? read.sources.flatMap((source) => source.bots.map((bot) => ({ source, bot })))
      : []
  // With nothing found there is nothing to pick: straight to asking the old bot.
  const nothingFound = read.status !== 'loading' && picks.length === 0
  const exporting = nothingFound || fromExport
  // A pick from another computer's list, before the host changed, gives way to this one's first.
  const pick = exporting
    ? null
    : (picks.find((entry) => picked && importPickKey(entry) === importPickKey(picked)) ??
      picks[0] ??
      null)
  const exportPaths = exportImportPaths(exported)
  // A bot imported before starts unnamed: Update it, or name a new bot to make another.
  const defaultName =
    pick && !pick.bot.importedAs ? sliceAtCodeUnitLimit(pick.bot.name, BOT_NAME_MAX_LENGTH) : ''
  const name = typedName ?? defaultName
  const trimmedName = name.trim()
  const again = pick?.bot.importedAs && !trimmedName ? pick.bot.importedAs : null
  const hostBots = useHostBots(hostId, open && again !== null)
  const existing = again ? hostBots.find((bot) => bot.id === again.botId) : null
  const exportName =
    exporting && typedName === null && exportPaths
      ? botNameFromExportFolder(exportPaths.path)
      : null
  const suggestion = exportName && sliceAtCodeUnitLimit(exportName, BOT_NAME_MAX_LENGTH)

  // The export's folder is picked on this computer, which a server can't read.
  const notOnServer =
    exporting && hostId !== LOCAL_EXECUTION_HOST_ID
      ? t(
          'bots.import.exportLocalHost',
          'Choose this computer as the host to import a local folder. {{host}} can’t read it.',
          { host: hostChoice.host.label }
        )
      : null
  const ready =
    !notOnServer && Boolean(trimmedName) && (exporting ? exportPaths !== null : pick !== null)
  // Enter and the Create button share this, so neither creates before the agents are known.
  const canCreate =
    ready && !creating && !hostChoice.busy && !intake.reading && !blocked && choices.length > 0

  const close = (): void => {
    setPicked(null)
    setFromExport(false)
    setExported(NO_EXPORT)
    setTypedName(null)
    intake.dismiss()
    // A run handed to the bot made goes on; any other ends here.
    face.reset()
    // Reset the dirty flag after clearing the generation prompt.
    picture.reset()
    agentSetup.reset()
    hostChoice.reset()
    onOpenChange(false)
  }

  const hasTypedNameDraft = typedName !== null && typedName.trim() !== defaultName.trim()
  const hasUnsavedDraft =
    hasTypedNameDraft ||
    exportPaths !== null ||
    picked !== null ||
    exported.reply.trim().length > 0 ||
    picture.dirty ||
    agentSetup.dirty ||
    Boolean(hostChoice.dirty) ||
    intake.reading

  const { handleManageHosts, confirmIfIdle } = useBotDialogLeaveGuards({
    createInFlight,
    hasUnsavedManageHostsDraft: hasUnsavedDraft,
    hasUnsavedInDialogDraft: hasTypedNameDraft,
    close
  })
  const confirmDiscard = useConfirmDiscardDraftAction(hasUnsavedDraft)
  const leaveDialog = (afterClose?: () => void): void => {
    if (createInFlight.current) {
      return
    }
    confirmDiscard(() => {
      if (!createInFlight.current) {
        close()
        afterClose?.()
      }
    })
  }

  const create = async (): Promise<void> => {
    const importFrom = exporting
      ? exportPaths && {
          app: 'export' as const,
          path: exportPaths.path,
          ...(exportPaths.files.length ? { files: exportPaths.files } : {}),
          name: trimmedName,
          ...(exported.reply.trim() ? { reply: exported.reply } : {})
        }
      : pick && {
          app: pick.source.app,
          path: pick.bot.absolutePath,
          agent: pick.bot.agent,
          name: pick.bot.name
        }
    if (!canCreate || !importFrom || createInFlight.current) {
      return
    }
    createInFlight.current = true
    setCreating(true)
    const follow = followedByPicture(face, { hostId, name: trimmedName })
    try {
      // The bot exists once this resolves, whatever opening it does.
      const bot = await follow(
        createBot(hostId, {
          name: trimmedName,
          ...agentSetup.setup,
          avatar: picture.avatar,
          avatarColor: picture.avatarColor,
          avatarOutfit: picture.avatarOutfit,
          importFrom
        }).then(picture.saveUpload)
      )
      openingChat.current = true
      close()
      void openCreatedBot(bot).then((opened) => {
        if (opened) {
          onCreated?.(bot)
        }
      })
    } catch (error) {
      toast.error(botErrorMessage(error))
    } finally {
      createInFlight.current = false
      setCreating(false)
    }
  }

  // The bot an earlier import made gets the new things, instead of a second bot.
  const update = async (): Promise<void> => {
    if (!existing || !pick || createInFlight.current) {
      return
    }
    openingChat.current = true
    close()
    const opened = await openBotHomeTab(existing, {
      draft: t('bots.import.updateDraft', 'Bring over anything new from {{name}} in {{app}}.', {
        name: pick.bot.name,
        app: BOT_IMPORT_APP_LABELS[pick.source.app]
      })
    }).catch(() => false)
    if (!opened) {
      toast.error(
        t('bots.import.chatFailed', 'Couldn’t open the chat with {{bot}}.', { bot: existing.name })
      )
    }
  }

  const description = (): string => {
    if (again) {
      return t(
        'bots.import.updateInChat',
        'Draft an update request in {{bot}}’s chat, or enter a new name to create a separate bot.',
        { bot: again.name }
      )
    }
    if (read.status === 'failed') {
      return t(
        'bots.import.sourcesFailed',
        'Couldn’t check for bots. Reopen to retry or use an export.'
      )
    }
    if (nothingFound) {
      return t(
        'bots.import.noneFoundExport',
        'No bots found in OpenClaw, Hermes or OpenBot. Use an export instead.'
      )
    }
    if (exporting) {
      return t('bots.import.exportSetup', 'Use a folder from your old bot to set up a new one.')
    }
    return read.status === 'loading'
      ? t('bots.import.checking', 'Checking for bots…')
      : t('bots.import.description', 'Your new bot reads the old one and sets itself up.')
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : leaveDialog())}>
      <DialogContent
        size="form"
        showCloseButton
        busy={creating}
        className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] grid-rows-[auto_minmax(0,1fr)] overflow-hidden [&>[data-slot=dialog-close]]:top-5.5"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          nameRef.current?.focus()
        }}
        onCloseAutoFocus={(event) => {
          if (openingChat.current) {
            openingChat.current = false
            event.preventDefault()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle className="min-w-0">
            <ImportBotSourceTitle
              picks={picks}
              picked={pick}
              disabled={creating}
              onPick={(next) =>
                confirmIfIdle(() => {
                  setPicked(next)
                  setTypedName(null)
                })
              }
            />
          </DialogTitle>
          <div className="scrollbar-sleek max-h-[20dvh] overflow-y-auto wrap-anywhere">
            <DialogDescription>{description()}</DialogDescription>
          </div>
        </DialogHeader>
        <form
          className="flex min-h-0 flex-col gap-4"
          onKeyDown={handleScreenFormSubmitKey}
          onSubmit={(event) => {
            event.preventDefault()
            void (again ? update() : create())
          }}
        >
          <div className="scrollbar-sleek -mx-5 -my-1 min-h-0 space-y-4 overflow-x-hidden overflow-y-auto px-5 py-1">
            <NewBotPictureButton
              picture={picture}
              intake={intake}
              submitted
              generate={face}
              disabled={creating}
              onLeaveForSettings={leaveDialog}
              readOnly={
                existing ? (
                  <BotAvatar
                    bot={existing}
                    size="large"
                    className="size-16 shrink-0 rounded-[18px] text-2xl"
                  />
                ) : undefined
              }
            >
              <div className="space-y-1">
                <Label variant="settings" htmlFor={nameId}>
                  {t('bots.new.name', 'Name')}
                </Label>
                <Input
                  id={nameId}
                  ref={nameRef}
                  variant="name"
                  disabled={creating}
                  aria-required={!again}
                  autoComplete="off"
                  spellCheck={false}
                  value={name}
                  maxLength={BOT_NAME_MAX_LENGTH}
                  placeholder={
                    again
                      ? t('bots.import.nameAnother', 'Name a new bot')
                      : t('bots.new.namePlaceholder', 'Name your bot')
                  }
                  onChange={(event) => setTypedName(event.target.value)}
                  onKeyDown={(event) => takeSuggestionOnTab(event, suggestion, setTypedName)}
                />
              </div>
              {suggestion ? (
                <BotNameSuggestion suggestion={suggestion} onTake={setTypedName} compact />
              ) : null}
            </NewBotPictureButton>
            {/* New bot's own Computer and Agent fields, so both dialogs pick where a bot runs the same way. */}
            {again ? null : (
              <BotRunsOnPicker
                hostChoice={hostChoice}
                setup={agentSetup.setup}
                model={menu.model}
                choices={choices}
                onSetupChange={agentSetup.setSetup}
                keptPermission={agentSetup.intent}
                chatDefault={agentSetup.chatDefault}
                onManageHosts={handleManageHosts}
                onLeaveForSettings={leaveDialog}
                disabled={creating}
              />
            )}
            {notOnServer ? (
              <p className="text-xs wrap-anywhere text-muted-foreground">{notOnServer}</p>
            ) : exporting ? (
              <ImportBotExportFields value={exported} onChange={setExported} disabled={creating} />
            ) : null}
          </div>
          <DialogFooter
            className="mt-0 shrink-0"
            start={
              picks.length > 0 ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={creating}
                  onClick={() =>
                    confirmIfIdle(() => {
                      setTypedName(null)
                      setFromExport((current) => !current)
                      nameRef.current?.focus()
                    })
                  }
                >
                  {fromExport ? <ArrowLeft /> : <FolderInput />}
                  {fromExport
                    ? t('bots.import.back', 'Back')
                    : t('bots.import.fromExport', 'From export')}
                </Button>
              ) : undefined
            }
          >
            <BotCreateButton
              type="submit"
              busy={creating}
              disabled={again ? !existing : !canCreate}
            >
              {again ? t('bots.import.openChat', 'Open chat') : t('bots.import.import', 'Import')}
            </BotCreateButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
