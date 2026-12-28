import { useState } from 'react'
import { AlertCircle } from 'lucide-react'
import type { DocPreviewFileFailure } from '../../../../../shared/document-preview/doc-preview-scheme'
import { Collapse } from '@/components/ui/collapse'
import { useTranslate } from '@/i18n/use-translate'
import { docPreviewNotices } from './doc-preview-failure-messages'
import {
  DocPreviewNetworkBlockedBanner,
  type DocPreviewBlockedRequests
} from './doc-preview-network-block'

/** What a rendered document is missing, above the document itself. */
export function DocPreviewNoticeStrips({
  downloadBlocked,
  assetFailures,
  blockedRequests,
  onOpenExternally
}: {
  downloadBlocked: boolean
  assetFailures: DocPreviewFileFailure[]
  blockedRequests: DocPreviewBlockedRequests | null
  onOpenExternally: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const notices = docPreviewNotices(downloadBlocked, assetFailures, t)
  const [lastNotices, setLastNotices] = useState(notices)
  if (notices.length > 0 && notices.join('\u0000') !== lastNotices.join('\u0000')) {
    setLastNotices(notices)
  }
  const [lastBlocked, setLastBlocked] = useState(blockedRequests)
  if (blockedRequests !== null && blockedRequests !== lastBlocked) {
    setLastBlocked(blockedRequests)
  }
  const displayedNotices = notices.length > 0 ? notices : lastNotices
  const displayedBlocked = blockedRequests ?? lastBlocked
  return (
    <>
      <Collapse open={notices.length > 0}>
        {displayedNotices.map((notice) => (
          <div
            key={notice}
            className="flex shrink-0 items-center gap-1.5 border-b px-2 py-1 text-xs text-muted-foreground"
            role="status"
            title={notice}
          >
            <AlertCircle className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{notice}</span>
          </div>
        ))}
      </Collapse>
      <Collapse open={blockedRequests !== null}>
        {displayedBlocked ? (
          <DocPreviewNetworkBlockedBanner
            blocked={displayedBlocked}
            onOpenExternally={onOpenExternally}
          />
        ) : null}
      </Collapse>
    </>
  )
}
