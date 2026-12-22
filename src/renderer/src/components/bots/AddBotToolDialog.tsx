import { useTranslate } from '@/i18n/use-translate'
import React, { useEffect, useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import type { Bot } from '../../../../shared/bot-types'
import type { BotOwnTool, BotToolContext, BotToolDetails } from '../../../../shared/bot-tools'
import {
  botToolErrorMessage,
  readBotToolContext,
  readBotToolDetails,
  saveBotTool
} from './bot-tools-client'
import { useBotTools } from './bot-tool-checks'
import { BotToolEditor } from './BotToolEditor'
import { useBotHostLabel } from './use-bot-host-label'
import { botHostTakes } from './bot-host-capability'
import { BOTS_TOOLS_SERVER_NAME_RUNTIME_CAPABILITY } from '../../../../shared/bot-runtime-capabilities'

/** The tool editor once the bot's tool context (and a saved tool) is read; Add by URL hosts it too. */
export function LoadedEditor({
  heading,
  bot,
  name,
  toolId,
  close,
  onSaved,
  onSavingChange
}: {
  bot: Bot
  name?: string
  heading?: React.ReactNode
  /** The edited tool's opaque id: its details and save follow it, never a tool at its old name. */
  toolId?: string
  close: () => void
  /** After a save, with the tool as the host keeps it; defaults to close. */
  onSaved?: (tool: BotOwnTool) => void
  onSavingChange: (saving: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  // Names only, to keep a new one free: no check starts the servers.
  const { view } = useBotTools(bot, 'none')
  const [loaded, setLoaded] = useState<{ context: BotToolContext; saved?: BotToolDetails } | null>(
    null
  )
  const [error, setError] = useState<string | null>(null)
  const { hostId, id: botId } = bot
  const host = useBotHostLabel(hostId)
  // Only a host whose update takes an id gets one, so the read and the save agree.
  const byId =
    toolId && botHostTakes(bot, BOTS_TOOLS_SERVER_NAME_RUNTIME_CAPABILITY) ? toolId : undefined
  useEffect(() => {
    let live = true
    void Promise.all([
      readBotToolContext({ hostId, id: botId }),
      name ? readBotToolDetails({ hostId, id: botId }, name, byId) : undefined
    ]).then(
      ([context, saved]) => {
        if (live) {
          // A rename rereads the same tool by id: the draft keeps the version it was read at.
          setLoaded((previous) => (previous?.saved && byId ? previous : { context, saved }))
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
  }, [hostId, botId, name, byId])
  if (!loaded || view.status !== 'ready') {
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
    'own' in view.tools
      ? [
          ...view.tools.own.filter((tool) => tool.name !== name).map((tool) => tool.name),
          ...view.tools.inherited.filter((tool) => !tool.plugin).map((tool) => tool.name)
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
      onSave={async (config, { generatedName }) => {
        const tool = await saveBotTool(
          bot,
          config,
          loaded.saved && name
            ? { name, version: loaded.saved.version, ...(byId ? { id: byId } : {}) }
            : undefined,
          generatedName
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
  toolId,
  onSaved
}: {
  bot: Bot
  open: boolean
  onOpenChange: (open: boolean) => void
  name?: string
  toolId?: string
  /** After a save, with the saved tool; the host closes the dialog. Defaults to closing it. */
  onSaved?: (tool: BotOwnTool) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [saving, setSaving] = useState(false)
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!saving) {
          onOpenChange(next)
        }
      }}
    >
      <DialogContent surface="security" scrollable className="sm:max-w-lg">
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
            key={toolId ?? name ?? 'new'}
            bot={bot}
            name={name}
            toolId={toolId}
            close={() => onOpenChange(false)}
            onSaved={onSaved}
            onSavingChange={setSaving}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
