import { useEffect, useState } from 'react'
import { Label } from '@/components/ui/label'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
import { useTranslate } from '@/i18n/use-translate'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import type { ApiKeyAuditRecord } from '../../../../../shared/api-keys/api-keys-types'
import type { BrowserPasswordAgentAuditApproval } from '../../../../../shared/browser/passwords/browser-password-agent-access'

const SHOWN = 20

/** Records carry no id; their own fields, numbered where two are alike, keep rows apart. */
function keyedRecords(records: ApiKeyAuditRecord[]): { key: string; record: ApiKeyAuditRecord }[] {
  const seen = new Map<string, number>()
  return records.map((record) => {
    const base = [
      record.at,
      record.action,
      record.caller.kind,
      record.caller.id,
      record.result
    ].join(':')
    const count = seen.get(base) ?? 0
    seen.set(base, count + 1)
    return { key: count === 0 ? base : `${base}:${count}`, record }
  })
}

/** The last agent uses of this key: when, who, how it was approved, and where it went. */
export function ApiKeyAuditList({ entryId }: { entryId: string }): React.JSX.Element {
  const t = useTranslate()
  const bots = useBots(useBotsEnabled())
  // `readAt` dates the list, so times read the same on every render until it is read again.
  const [read, setRead] = useState<{
    records: ApiKeyAuditRecord[]
    readAt: number
  } | null>(null)

  useEffect(() => {
    let live = true
    void window.api.apiKeys
      .listAudit({ entryId })
      .then((records) => live && setRead({ records: records ?? [], readAt: Date.now() }))
    return () => {
      live = false
    }
  }, [entryId])

  const approvalText = (approval: BrowserPasswordAgentAuditApproval): string => {
    switch (approval) {
      case 'touch-id':
        return t('settings.apiKeys.log.touchId', 'Approved with Touch ID')
      case 'dialog':
        return t('settings.apiKeys.log.dialog', 'Approved in a dialog')
      case 'allow-rule':
        return t('settings.apiKeys.log.allowRule', 'Allowed without asking')
      case 'denied':
        return t('settings.apiKeys.log.denied', 'Refused')
      case 'none':
        return t('settings.apiKeys.log.none', 'Not asked')
    }
  }
  const callerText = (record: ApiKeyAuditRecord): string => {
    const { caller } = record
    if (caller.kind === 'bot') {
      const bot = caller.id ? bots.find((entry) => entry.id === caller.id) : undefined
      return bot?.name ?? t('settings.apiKeys.log.deletedBot', 'Deleted bot')
    }
    return caller.kind === 'paired-device'
      ? t('settings.apiKeys.log.pairedDevice', 'Agent on a paired device')
      : t('settings.apiKeys.log.agent', 'Agent on this computer')
  }
  const actionText = (record: ApiKeyAuditRecord): string => {
    if (record.action === 'key-http') {
      return `${record.method ?? ''} ${record.host ?? ''}`.trim()
    }
    return record.launch === 'bot-launch'
      ? t('settings.apiKeys.log.botLaunch', 'Granted at bot start')
      : t('settings.apiKeys.log.keysRun', 'Granted to {{program}}', {
          program: record.program ?? ''
        })
  }

  return (
    <div className="space-y-1.5">
      <Label>{t('settings.apiKeys.log.title', 'Agent uses')}</Label>
      {read === null ? null : read.records.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t('settings.apiKeys.log.empty', 'No agent has used this key.')}
        </p>
      ) : (
        <ul className="scrollbar-sleek max-h-40 space-y-1 overflow-y-auto text-xs">
          {keyedRecords(read.records.slice(0, SHOWN)).map(({ key, record }) => (
            <li key={key} className="flex flex-wrap gap-x-2">
              <span className="text-muted-foreground">
                {formatUiRelativeTime(record.at - read.readAt)}
              </span>
              <span>{callerText(record)}</span>
              <span className="font-mono">{actionText(record)}</span>
              <span className="text-muted-foreground">{approvalText(record.approval)}</span>
              <span className="font-mono">{record.result}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
