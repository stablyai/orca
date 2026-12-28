import type React from 'react'
import { useState } from 'react'
import { X } from 'lucide-react'
import type {
  AiVaultListResult,
  AiVaultScanIssue
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  aiVaultScanNoticeIssues,
  aiVaultScanNoticeKey,
  blockingAiVaultScanIssue,
  skippedAiVaultTranscriptIssues
} from '../../../../../../shared/ai-vault/scanning/ai-vault-scan-issue-state'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { aiVaultScanIssueDisplayText } from './ai-vault-scan-issue-copy'

const SKIPPED_TRANSCRIPT_REASON_LIMIT = 3

// Persist dismissed notices across sidebar tab switches and background refreshes in this session.
const dismissedNoticeKeys = new Set<string>()

// Expose distinct scanner reasons, capped so large issue sets cannot overwhelm the panel.
function skippedTranscriptReasons(skipped: readonly AiVaultScanIssue[]): string[] {
  const reasons = new Set<string>()
  for (const issue of skipped) {
    const message = aiVaultScanIssueDisplayText(issue).trim()
    if (message) {
      reasons.add(message)
    }
    if (reasons.size === SKIPPED_TRANSCRIPT_REASON_LIMIT) {
      break
    }
  }
  return [...reasons]
}

// Coded scanner copy is translated; other scanner-authored messages carry host/path details verbatim.
export function AiVaultScanIssueBanners({
  scanResult
}: {
  scanResult: AiVaultListResult | null
}): React.JSX.Element {
  const t = useTranslate()
  const [, setDismissVersion] = useState(0)
  const dismiss = (key: string): void => {
    dismissedNoticeKeys.add(key)
    setDismissVersion((v) => v + 1)
  }

  const blocking = blockingAiVaultScanIssue(scanResult)
  const blockingKey = blocking ? aiVaultScanNoticeKey(blocking) : null
  const visibleBlocking =
    blocking && blockingKey && !dismissedNoticeKeys.has(blockingKey) ? blocking : null

  const skipped = skippedAiVaultTranscriptIssues(scanResult)
  const reasons = skippedTranscriptReasons(skipped)
  const skippedKey = skipped.length > 0 ? `skipped:${skipped.length}:${reasons.join('|')}` : null
  const showSkipped = Boolean(skippedKey && !dismissedNoticeKeys.has(skippedKey))

  const visibleNotices = aiVaultScanNoticeIssues(scanResult).filter(
    (issue) => !dismissedNoticeKeys.has(aiVaultScanNoticeKey(issue))
  )
  const hasNoticeRows = visibleNotices.length > 0 || showSkipped
  const closeLabel = t('common.close', 'Close')

  return (
    <>
      {visibleBlocking && blockingKey ? (
        <div className="flex items-start gap-2 border-b border-sidebar-border px-3 py-2 text-xs text-destructive wrap-anywhere">
          <span className="min-w-0 flex-1">{aiVaultScanIssueDisplayText(visibleBlocking)}</span>
          <Button
            variant="ghost-destructive"
            size="icon-xs"
            className="size-5 shrink-0"
            onClick={() => dismiss(blockingKey)}
            aria-label={closeLabel}
          >
            <X className="size-3" />
          </Button>
        </div>
      ) : null}
      {hasNoticeRows ? (
        // Why bounded: host and scope notices can outgrow the panel and hide the list.
        <div
          data-testid="ai-vault-scan-notices"
          className="scrollbar-sleek max-h-24 shrink-0 overflow-y-auto border-b border-sidebar-border [&>:last-child]:border-b-0"
        >
          {visibleNotices.map((issue) => {
            const key = aiVaultScanNoticeKey(issue)
            return (
              <div
                key={key}
                className={`flex items-start gap-2 border-b border-sidebar-border px-3 py-1.5 text-[11px] wrap-anywhere ${
                  issue.kind === 'host' ? 'text-destructive' : 'text-muted-foreground'
                }`}
              >
                <span className="min-w-0 flex-1">{aiVaultScanIssueDisplayText(issue)}</span>
                <Button
                  variant={issue.kind === 'host' ? 'ghost-destructive' : 'ghost-muted'}
                  size="icon-xs"
                  className="size-5 shrink-0"
                  onClick={() => dismiss(key)}
                  aria-label={closeLabel}
                >
                  <X className="size-3" />
                </Button>
              </div>
            )
          })}
          {showSkipped && skippedKey ? (
            <>
              <div className="flex items-center gap-2 border-b border-sidebar-border px-3 py-1.5 text-[11px] text-muted-foreground">
                <span className="min-w-0 flex-1">
                  {t(
                    'auto.components.right.sidebar.AiVaultPanel.transcriptsSkippedCount',
                    '{{count}} transcripts skipped',
                    { count: skipped.length, defaultValue_one: '{{count}} transcript skipped' }
                  )}
                </span>
                <Button
                  variant="ghost-muted"
                  size="icon-xs"
                  className="size-5 shrink-0"
                  onClick={() => dismiss(skippedKey)}
                  aria-label={closeLabel}
                >
                  <X className="size-3" />
                </Button>
              </div>
              {reasons.map((reason) => (
                <div
                  key={reason}
                  className="border-b border-sidebar-border px-3 py-1.5 text-[11px] text-muted-foreground wrap-anywhere"
                >
                  {reason}
                </div>
              ))}
            </>
          ) : null}
        </div>
      ) : null}
    </>
  )
}
