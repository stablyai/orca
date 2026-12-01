// Import from another app: pick a bot OpenClaw, Hermes or OpenBot keeps on this computer, or an export the
// old bot made, and create the Orca bot whose first turn brings it over. One row: picture and name.
import React, { useRef, useState } from 'react'
import { toast } from 'sonner'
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
import { useTranslate } from '@/i18n/use-translate'
import { createBot, openBotHomeTab, readHostBots } from '@/lib/bot-catalog'
import { BOT_NAME_MAX_LENGTH, type Bot } from '../../../../shared/bot-types'
import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'
import {
  BOT_IMPORT_APP_LABELS,
  botNameFromExportFolder,
  type BotImportCandidate,
  type BotImportSource
} from '../../../../shared/bots/bot-import'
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
import { importPickKey, ImportBotSourceList, useImportPickCandidates } from './ImportBotSourceList'
import { NewBotPictureButton } from './NewBotPictureButton'
import { useBotAgentMenu } from './use-bot-agent-choices'
import { useBotCreateHost } from './bot-create-hosts'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { useBotAgentSetup } from './use-bot-agent-setup'
import { useNewBotHostLooks, useNewBotPicture } from './use-new-bot-picture'
import { followedByPicture, useNewBotDialogPicture } from './use-new-bot-generate-face'
import { useBotPickSearch } from './use-bot-pick-search'
import { useImportBotDialogLifecycle } from './use-import-bot-dialog-lifecycle'
import { useImportBotLeaveGuards } from './use-import-bot-leave-guards'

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
  const hostChoice = useBotCreateHost(open)
  const { hostId, blocked } = hostChoice.host
  const read = useBotImportSources(open, hostId)
  const [picked, setPicked] = useState<{ key: string; hostId: typeof hostId } | null>(null)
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
  const actionInFlight = useRef(false)
  // Kept by the dialog, not its picture button, so a run outlives the popover; only dismissing the dialog
  // ends it.
  const { intake, face } = useNewBotDialogPicture(picture, creating)

  const candidates = useImportPickCandidates(read)
  // With nothing found there is nothing to pick: straight to asking the old bot.
  const nothingFound = read.status !== 'loading' && candidates.length === 0
  const exporting = nothingFound || fromExport
  // A pick from another computer's list, before the host changed, gives way to this one's first.
  const pick = exporting
    ? null
    : ((
        candidates.find((entry) => picked?.hostId === hostId && picked.key === entry.key) ??
        candidates[0]
      )?.item ?? null)
  const pickedKey = pick ? importPickKey(pick) : null
  const exportPaths = exportImportPaths(exported)
  const { name, again, existing, action } = resolveTarget(pick, typedName)
  const exportName =
    exporting && typedName === null && exportPaths
      ? botNameFromExportFolder(exportPaths.path)
      : null
  const suggestion = exportName && sliceAtCodeUnitLimit(exportName, BOT_NAME_MAX_LENGTH)

  // The export's folder is picked on this computer, which a server can't read.
  const notOnServer =
    exporting && hostId !== LOCAL_EXECUTION_HOST_ID
      ? t(
          'bots.import.exportNotOnServer',
          'Export folders on this computer can’t go to {{host}} yet. Copy the folder to {{host}}, or create the bot here.',
          { host: hostChoice.host.label }
        )
      : null
  const { nameInput, sourceListRef, close } = useImportBotDialogLifecycle({
    open,
    hostId,
    showingSources: !exporting,
    onOpenChange,
    reset: () => {
      setPicked(null)
      setFromExport(false)
      setExported(NO_EXPORT)
      setTypedName(null)
      intake.dismiss()
      picture.reset()
      // A run handed to the bot made goes on; any other ends here.
      face.reset()
      agentSetup.reset()
      hostChoice.reset()
    }
  })

  const { handleManageHosts, confirmIfIdle } = useImportBotLeaveGuards({
    actionInFlight,
    defaultName: pick && !pick.bot.importedAs ? pick.bot.name : '',
    typedName,
    otherDraft:
      exportPaths !== null ||
      picked !== null ||
      exported.reply.trim().length > 0 ||
      picture.dirty ||
      agentSetup.dirty ||
      Boolean(hostChoice.dirty) ||
      intake.reading,
    close
  })

  // What the name field, the footer and the search shortcut would do with `target`.
  function resolveTarget(target: ImportPick | null, draftName: string | null) {
    // A bot imported before starts unnamed: Update it, or name a new bot to make another.
    const name = draftName ?? (target && !target.bot.importedAs ? target.bot.name : '')
    const trimmedName = name.trim()
    const again = target?.bot.importedAs && !trimmedName ? target.bot.importedAs : null
    const existing = again
      ? (readHostBots(hostId).find((bot) => bot.id === again.botId) ?? null)
      : null
    const paths = exportImportPaths(exported)
    const importFrom: NonNullable<Parameters<typeof createBot>[1]['importFrom']> | null =
      nothingFound || fromExport
        ? hostId === LOCAL_EXECUTION_HOST_ID && paths
          ? {
              app: 'export',
              path: paths.path,
              ...(paths.files.length ? { files: paths.files } : {}),
              name: trimmedName,
              ...(exported.reply.trim() ? { reply: exported.reply } : {})
            }
          : null
        : target && {
            app: target.source.app,
            path: target.bot.absolutePath,
            agent: target.bot.agent,
            name: target.bot.name
          }
    // Update opens the earlier bot, so it needs none of what creating one does.
    const action =
      !open || creating
        ? null
        : again
          ? existing && target
            ? { kind: 'update' as const, existing, target }
            : null
          : importFrom && trimmedName && !intake.reading && !blocked && choices.length > 0
            ? { kind: 'create' as const, name: trimmedName, importFrom }
            : null
    return { name, trimmedName, again, existing, action }
  }

  const applyPick = (next: ImportPick): void => {
    setPicked({ key: importPickKey(next), hostId })
    setTypedName(null)
  }
  const selectPick = (next: ImportPick): void => confirmIfIdle(() => applyPick(next))

  // Enter, the footer button and the search shortcut all act through here, once at a time.
  async function runAction(next: typeof action): Promise<void> {
    if (!next || actionInFlight.current) {
      return
    }
    actionInFlight.current = true
    try {
      if (next.kind === 'update') {
        close()
        // The bot an earlier import made gets the new things, instead of a second bot.
        await openBotHomeTab(next.existing, {
          draft: t('bots.import.updateDraft', 'Bring over anything new from {{name}} in {{app}}.', {
            name: next.target.bot.name,
            app: BOT_IMPORT_APP_LABELS[next.target.source.app]
          })
        })
        return
      }
      setCreating(true)
      const follow = followedByPicture(face, { hostId, name: next.name })
      // The bot exists once this resolves, whatever opening it does.
      const bot = await follow(
        createBot(hostId, {
          name: next.name,
          ...agentSetup.setup,
          avatar: picture.avatar,
          avatarColor: picture.avatarColor,
          avatarOutfit: picture.avatarOutfit,
          importFrom: next.importFrom
        }).then(picture.saveUpload)
      )
      const opened = await openCreatedBot(bot)
      close()
      if (opened) {
        onCreated?.(bot)
      }
    } catch (error) {
      toast.error(botErrorMessage(error))
    } finally {
      actionInFlight.current = false
      setCreating(false)
    }
  }

  const search = useBotPickSearch({
    candidates,
    scope: hostId,
    enabled: open && !exporting && read.status === 'ready',
    isPicked: (item) => importPickKey(item) === pickedKey,
    isDisabled: () => creating,
    onPick: selectPick,
    // Only the highlighted row, never a pick the search has hidden.
    onSubmit: (target) => {
      if (!target || actionInFlight.current) {
        return
      }
      const samePick = importPickKey(target) === pickedKey
      const next = resolveTarget(target, samePick ? typedName : null).action
      if (next) {
        if (!samePick) {
          applyPick(target)
        }
        void runAction(next)
      }
    }
  })

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : !actionInFlight.current && close())}
    >
      <DialogContent
        size="confirm"
        scrollable
        showCloseButton={false}
        onEscapeKeyDown={search.onEscapeKeyDown}
      >
        <DialogHeader>
          <DialogTitle className="min-w-0">
            {pick
              ? t('bots.import.titleFrom', 'Import from {{source}}', {
                  source: BOT_IMPORT_APP_LABELS[pick.source.app]
                })
              : t('bots.import.title', 'Import from another app')}
          </DialogTitle>
          {exporting ? (
            <DialogDescription>
              {t(
                'bots.import.exportDescription',
                'Ask your old bot for a copy of itself, then give the copy to your new bot.'
              )}
            </DialogDescription>
          ) : (
            <DialogDescription className="sr-only">
              {t('bots.import.description', 'Your new bot reads the old one and sets itself up.')}
            </DialogDescription>
          )}
        </DialogHeader>
        <NewBotPictureButton
          picture={picture}
          intake={intake}
          submitted
          generate={face}
          disabled={creating}
          pencil="hover"
          readOnly={
            existing ? (
              <BotAvatar bot={existing} size="large" className="size-16 shrink-0 rounded-[18px]" />
            ) : undefined
          }
        >
          <Input
            ref={nameInput}
            aria-label={t('bots.new.name', 'Name')}
            autoFocus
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
            onKeyDown={(event) => {
              if (
                !takeSuggestionOnTab(event, suggestion, setTypedName) &&
                event.key === 'Enter' &&
                !event.repeat
              ) {
                void runAction(action)
              }
            }}
          />
          {/* Only when it has something to say, so the field stays centred on the picture. */}
          {suggestion || again ? (
            <BotNameSuggestion suggestion={suggestion} onTake={setTypedName} compact>
              {again ? (
                <span className="truncate text-xs leading-4 text-muted-foreground">
                  {t('bots.import.importedBefore', '{{bot}} came from this bot', {
                    bot: again.name
                  })}
                </span>
              ) : null}
            </BotNameSuggestion>
          ) : null}
        </NewBotPictureButton>
        {!exporting && candidates.length > 1 ? (
          <ImportBotSourceList
            key={hostId}
            ref={sourceListRef}
            search={search}
            pickedKey={pickedKey}
            poppedKey={picked?.hostId === hostId ? picked.key : null}
            disabled={creating}
            onPick={selectPick}
          />
        ) : null}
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
            disabled={creating}
          />
        )}
        {candidates.length > 0 ? (
          <button
            type="button"
            className="-mt-1 self-start justify-self-start rounded-sm text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none"
            disabled={creating}
            onClick={() =>
              confirmIfIdle(() => {
                setTypedName(null)
                setFromExport((current) => !current)
              })
            }
          >
            {fromExport
              ? t('bots.import.back', 'Back')
              : t('bots.import.fromExport', 'From export')}
          </button>
        ) : null}
        {exporting ? (
          <div className="space-y-2">
            {nothingFound && read.status === 'ready' ? (
              <p className="text-xs text-muted-foreground">
                {t(
                  'bots.import.noneFoundNote',
                  'No bots found in OpenClaw (~/.openclaw), Hermes (~/.hermes) or OpenBot.'
                )}
              </p>
            ) : null}
            <ImportBotExportFields value={exported} onChange={setExported} />
            {notOnServer ? <p className="text-xs text-muted-foreground">{notOnServer}</p> : null}
          </div>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="ghost" size="sm" disabled={creating} onClick={close}>
            {t('bots.new.cancel', 'Cancel')}
          </Button>
          {again ? (
            <Button
              type="button"
              size="sm"
              disabled={!action}
              onClick={() => void runAction(action)}
            >
              {t('bots.import.update', 'Update {{bot}}', { bot: again.name })}
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              disabled={!action}
              onClick={() => void runAction(action)}
            >
              {creating
                ? t('bots.import.importing', 'Importing…')
                : t('bots.import.import', 'Import')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
