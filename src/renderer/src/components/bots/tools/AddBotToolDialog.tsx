import { useTranslate } from '@/i18n/use-translate'
import React, { useEffect, useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import type { Bot } from '../../../../../shared/bot-types'
import type {
  BotOwnTool,
  BotToolContext,
  BotToolDetails,
  BotTools
} from '../../../../../shared/bot-tools'
import {
  botToolErrorMessage,
  readBotToolContext,
  readBotToolDetails,
  saveBotTool
} from './bot-tools-client'
import { useBotTools } from './bot-tool-checks'
import { BotToolEditor } from './BotToolEditor'
import { useBotHostLabel } from '../hosts/use-bot-host-label'

/** The tool editor once the bot's tool context (and a saved tool) is read; Add by URL hosts it too. */
export function LoadedEditor({
  heading,
  bot,
  name,
  close,
  onSaved,
  onSavingChange,
  onUnsavedChange
}: {
  bot: Bot
  name?: string
  heading?: React.ReactNode
  close: () => void
  /** After a save, with the tool as the host keeps it; defaults to close. */
  onSaved?: (tool: BotOwnTool) => void
  onSavingChange: (saving: boolean) => void
  onUnsavedChange?: (unsaved: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  // Names only, to keep a new one free: no check starts the servers.
  const { view } = useBotTools(bot, 'none')
  // The last list read: a re-read must not unmount the editor and its unsaved text.
  const [tools, setTools] = useState<BotTools | null>(null)
  if (view.status === 'ready' && view.tools !== tools) {
    setTools(view.tools)
  }
  const [loaded, setLoaded] = useState<{ context: BotToolContext; saved?: BotToolDetails } | null>(
    null
  )
  const [error, setError] = useState<string | null>(null)
  const { hostId, id: botId } = bot
  const host = useBotHostLabel(hostId)
  useEffect(() => {
    let live = true
    void Promise.all([
      readBotToolContext({ hostId, id: botId }),
      name ? readBotToolDetails({ hostId, id: botId }, name) : undefined
    ]).then(
      ([context, saved]) => {
        if (live) {
          setLoaded({ context, saved })
        }
      },
      (caught: unknown) => {
        if (live) {
          setError(botToolErrorMessage(caught))
        }
      }
    )
    return () => {
      live = false
    }
  }, [hostId, botId, name])
  if (!loaded || !tools) {
    return (
      <div className="scrollbar-sleek min-h-0 overflow-y-auto wrap-anywhere">
        {heading}
        <p className="text-xs text-muted-foreground" role="status">
          {error ??
            (view.status === 'error'
              ? view.message
              : t('settings.bots.tools.details.reading', 'Reading tool details…'))}
        </p>
      </div>
    )
  }
  const taken = new Set(
    'own' in tools
      ? [
          ...tools.own.filter((tool) => tool.name !== name).map((tool) => tool.name),
          ...tools.inherited.filter((tool) => !tool.plugin).map((tool) => tool.name)
        ]
      : []
  )
  return (
    <BotToolEditor
      heading={heading}
      {...loaded}
      host={host}
      taken={taken}
      onCancel={close}
      onSavingChange={onSavingChange}
      onUnsavedChange={onUnsavedChange}
      onSave={async (config) => {
        const tool = await saveBotTool(
          bot,
          config,
          loaded.saved && name ? { name, version: loaded.saved.version } : undefined
        )
        if (onSaved) {
          onSaved(tool)
        } else {
          close()
        }
      }}
    />
  )
}

export function AddBotToolDialog({
  bot,
  open,
  onOpenChange,
  name,
  onSaved
}: {
  bot: Bot
  open: boolean
  onOpenChange: (open: boolean) => void
  name?: string
  /** After a save, with the saved tool; the host closes the dialog. Defaults to closing it. */
  onSaved?: (tool: BotOwnTool) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [saving, setSaving] = useState(false)
  const [unsaved, setUnsaved] = useState(false)
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!saving) {
          onOpenChange(next)
        }
      }}
    >
      <DialogContent
        surface="security"
        scrollable
        className="sm:max-w-lg"
        onInteractOutside={preventOutsideDismissWhenDirty(() => unsaved)}
      >
        <DialogHeader>
          <DialogTitle>
            {name
              ? t('settings.bots.tools.details.editTitle', 'Edit tool')
              : t('settings.bots.tools.add', 'Add a tool')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'settings.bots.tools.details.scope',
              'Only {{name}} gets it, in addition to your own tools.',
              { name: bot.name }
            )}
          </DialogDescription>
        </DialogHeader>
        {open ? (
          <LoadedEditor
            key={name ?? 'new'}
            bot={bot}
            name={name}
            close={() => onOpenChange(false)}
            onSaved={onSaved}
            onSavingChange={setSaving}
            onUnsavedChange={setUnsaved}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
