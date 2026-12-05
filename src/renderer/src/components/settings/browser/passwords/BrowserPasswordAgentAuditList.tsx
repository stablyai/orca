import { useEffect, useState } from 'react'
import { Label } from '@/components/ui/label'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
import { useTranslate } from '@/i18n/use-translate'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import type {
  BrowserPasswordAgentAuditApproval,
  BrowserPasswordAgentAuditRecord
} from '../../../../../../shared/browser/passwords/browser-password-agent-access'

const SHOWN = 20

/** The last agent sign-ins with this login: when, who asked, how it was approved, and the result. */
export function BrowserPasswordAgentAuditList({
  browserProfileId,
  entryId
}: {
  browserProfileId: string
  entryId: string
}): React.JSX.Element {
  const t = useTranslate()
  const botsEnabled = useBotsEnabled()
  const bots = useBots(botsEnabled)
  // `readAt` dates the list, so times read the same on every render until it is read again.
  // `records` is null when the record could not be read, which is not the same as no sign-ins.
  const [read, setRead] = useState<{
    records: BrowserPasswordAgentAuditRecord[] | null
    readAt: number
  } | null>(null)

  useEffect(() => {
    let live = true
    const settle = (records: BrowserPasswordAgentAuditRecord[] | null): void => {
      if (live) {
        setRead({ records, readAt: Date.now() })
      }
    }
    window.api.browserPasswords
      .listAgentAudit({ browserProfileId, entryId })
      .then(settle, () => settle(null))
    return () => {
      live = false
    }
  }, [browserProfileId, entryId])

  const approvalText = (approval: BrowserPasswordAgentAuditApproval): string => {
    switch (approval) {
      case 'touch-id':
        return t('settings.browser.passwords.agentLog.touchId', 'Approved with Touch ID')
      case 'dialog':
        return t('settings.browser.passwords.agentLog.dialog', 'Approved in a dialog')
      case 'allow-rule':
        return t('settings.browser.passwords.agentLog.allowRule', 'Allowed without asking')
      case 'denied':
        return t('settings.browser.passwords.agentLog.denied', 'Refused')
      case 'none':
        return t('settings.browser.passwords.agentLog.none', 'Not asked')
    }
  }
  const callerText = (record: BrowserPasswordAgentAuditRecord): string => {
    const { caller } = record
    if (caller.kind === 'bot') {
      const bot = caller.id ? bots.find((entry) => entry.id === caller.id) : undefined
      if (bot) {
        return bot.name
      }
      // With bots turned off Orca reads no bots, so a bot it cannot find may still exist.
      return caller.id && !botsEnabled
        ? t('settings.browser.passwords.agent.botById', 'Bot {{id}}', { id: caller.id })
        : t('settings.browser.passwords.agent.deletedBot', 'Deleted bot')
    }
    return caller.kind === 'paired-device'
      ? t('settings.browser.passwords.agentLog.pairedDevice', 'Agent on a paired device')
      : t('settings.browser.passwords.agentLog.agent', 'Agent on this computer')
  }

  return (
    <div className="space-y-1.5">
      <Label>{t('settings.browser.passwords.agentLog.title', 'Agent sign-ins')}</Label>
      {read === null ? null : read.records === null ? (
        <p className="text-xs text-destructive">
          {t(
            'settings.browser.passwords.agentLog.unavailable',
            'Could not read the agent sign-ins for this login.'
          )}
        </p>
      ) : read.records.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t('settings.browser.passwords.agentLog.empty', 'No agent has used this login.')}
        </p>
      ) : (
        <ul className="scrollbar-sleek max-h-40 space-y-1 overflow-y-auto text-xs">
          {read.records.slice(0, SHOWN).map((record) => (
            <li
              key={`${record.at}-${record.caller.kind}-${record.caller.id}-${record.result}`}
              className="flex flex-wrap gap-x-2"
            >
              <span className="text-muted-foreground">
                {formatUiRelativeTime(record.at - read.readAt)}
              </span>
              <span>{callerText(record)}</span>
              <span className="text-muted-foreground">{approvalText(record.approval)}</span>
              <span className="font-mono">{record.result}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
