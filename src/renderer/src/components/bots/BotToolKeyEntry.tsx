// A tool whose saved key is missing on its computer: its row says so, and Enter key opens the
// Headers rows Add by URL uses, saved through the tool's own Edit save.
import React, { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { DialogError } from '@/components/ui/dialog-parts'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import type { BotRef } from '@/lib/bot-hosts'
import {
  BOT_TOOL_HEADER_NAME_PATTERN,
  type BotOwnTool,
  type BotToolDetails
} from '../../../../shared/bot-tools'
import {
  botToolDraftInput,
  draftFromServer,
  type SecretDraft
} from '../../../../shared/bots/bot-tool-draft'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import type { BotConnectorFix } from './bot-connector-row-parts'
import { botToolErrorMessage, readBotToolDetails, saveBotTool } from './bot-tools-client'
import { BotToolSecretRows } from './BotToolSecretRows'

export type BotToolKeyFix = {
  line: string
  /** Enter key; kept on the Connectors list while its rows are open on the page. */
  fix: BotConnectorFix
  entering: boolean
  close: () => void
}

/** The row's line and Enter key for a tool whose saved key is missing; null for any other tool. */
export function useBotToolKeyFix(tool: BotOwnTool, disabled: boolean): BotToolKeyFix | null {
  const t = useTranslate()
  const [entering, setEntering] = useState(false)
  if (!tool.keyMissing) {
    return null
  }
  return {
    line: t('bots.toolApp.keyMissing', 'Saved key is missing'),
    fix: {
      label: t('bots.toolApp.enterKey', 'Enter key'),
      onClick: () => setEntering(true),
      disabled,
      opensRow: true,
      ...(entering ? { listOnly: true } : {})
    },
    entering,
    close: () => setEntering(false)
  }
}

const emptyRow = (): SecretDraft => ({ id: createBrowserUuid(), key: '', value: '' })

export function BotToolKeyEntry({
  bot,
  name,
  onClose
}: {
  bot: BotRef
  name: string
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [details, setDetails] = useState<BotToolDetails | null>(null)
  const [rows, setRows] = useState<SecretDraft[]>(() => [emptyRow()])
  const [saving, setSaving] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const { hostId, id: botId } = bot
  useEffect(() => {
    let live = true
    void readBotToolDetails({ hostId, id: botId }, name).then(
      (read) => {
        if (live) {
          setDetails(read)
        }
      },
      (error: unknown) => {
        if (live) {
          setError(botToolErrorMessage(error))
        }
      }
    )
    return () => {
      live = false
    }
  }, [hostId, botId, name, attempt])
  const complete =
    rows.length > 0 &&
    rows.every((row) => BOT_TOOL_HEADER_NAME_PATTERN.test(row.key) && row.value !== '')
  const save = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (saving || !details || !complete) {
      return
    }
    setSaving(true)
    setError(null)
    const input = botToolDraftInput({ ...draftFromServer(details.server), headers: rows })
    void saveBotTool(bot, input, { name, version: details.version })
      .then(onClose)
      .catch((caught: unknown) => setError(botToolErrorMessage(caught)))
      .finally(() => setSaving(false))
  }
  return (
    <form className="mt-3 space-y-2" onSubmit={save}>
      <fieldset disabled={saving} className="min-w-0 space-y-2">
        <Label asChild>
          <legend>{t('settings.bots.tools.details.headers', 'Headers')}</legend>
        </Label>
        <BotToolSecretRows
          kind="header"
          rows={rows}
          onChange={(next) => {
            setRows(next)
            if (details) {
              setError(null)
            }
          }}
          locked
          autoFocus
        />
      </fieldset>
      {error ? (
        <DialogError
          className="[overflow-wrap:anywhere]"
          onRetry={
            !details
              ? () => {
                  setError(null)
                  setAttempt((value) => value + 1)
                }
              : undefined
          }
        >
          {error}
        </DialogError>
      ) : !details ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t('settings.bots.tools.details.reading', 'Reading tool details…')}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-3">
        <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={onClose}>
          {t('settings.bots.tools.details.cancel', 'Cancel')}
        </Button>
        <Button type="submit" size="sm" disabled={saving || !details || !complete}>
          {saving
            ? t('settings.bots.tools.details.saving', 'Saving…')
            : t('settings.bots.save', 'Save')}
        </Button>
      </div>
    </form>
  )
}
