// A tool whose saved key is missing on its computer: its row says so, and Enter key opens the
// Headers rows Add by URL uses, saved through the tool's own Edit save.
import React, { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import type { BotRef } from '@/lib/bot-hosts'
import {
  maySetUpBotTools,
  type BotOwnTool,
  type BotToolDetails
} from '../../../../../shared/bot-tools'
import {
  botToolDraftInput,
  draftFromServer,
  type SecretDraft
} from '../../../../../shared/bots/tools/bot-tool-draft'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { BotConnectorFix } from '../connectors/bot-connector-row-parts'
import { botToolErrorMessage, readBotToolDetails, saveBotTool } from './bot-tools-client'
import { BotToolSecretRows } from './BotToolSecretRows'

export type BotToolKeyFix = {
  line: string
  /** Enter key; kept on the Connectors list while its rows are open on the page. */
  fix: BotConnectorFix
  entering: boolean
  close: () => void
}

/** The row's line and Enter key for a tool whose saved key is missing; null for any other tool
 *  and for a teammate. */
export function useBotToolKeyFix(
  bot: { shareViewer?: object },
  tool: BotOwnTool,
  disabled: boolean
): BotToolKeyFix | null {
  const t = useTranslate()
  const [entering, setEntering] = useState(false)
  if (!tool.keyMissing || !maySetUpBotTools(bot)) {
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
          toast.error(botToolErrorMessage(error))
        }
      }
    )
    return () => {
      live = false
    }
  }, [hostId, botId, name])
  const complete = rows.length > 0 && rows.every((row) => row.key.trim() !== '' && row.value !== '')
  const save = (): void => {
    if (!details) {
      return
    }
    setSaving(true)
    const input = botToolDraftInput({ ...draftFromServer(details.server), headers: rows })
    void saveBotTool(bot, input, { name, version: details.version })
      .then(onClose)
      .catch((error: unknown) => toast.error(botToolErrorMessage(error)))
      .finally(() => setSaving(false))
  }
  return (
    <div className="mt-3 space-y-2">
      <Label>{t('settings.bots.tools.details.headers', 'Headers')}</Label>
      <BotToolSecretRows kind="header" rows={rows} onChange={setRows} locked />
      <div className="flex justify-end gap-2 border-t border-border pt-3">
        <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={onClose}>
          {t('settings.bots.tools.details.cancel', 'Cancel')}
        </Button>
        <Button type="button" size="sm" disabled={saving || !details || !complete} onClick={save}>
          {saving
            ? t('settings.bots.tools.details.saving', 'Saving…')
            : t('settings.bots.save', 'Save')}
        </Button>
      </div>
    </div>
  )
}
