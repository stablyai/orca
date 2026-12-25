import { AlertCircle } from 'lucide-react'
import type {
  DocPreviewFileFailure,
  DocPreviewNetworkBlocked
} from '../../../../../shared/document-preview/doc-preview-scheme'
import { useTranslate } from '@/i18n/use-translate'
import { docPreviewNotices } from './doc-preview-failure-messages'
import { DocPreviewNetworkBlockedBanner } from './doc-preview-network-block'

export type DocPreviewBlockedRequests = Pick<DocPreviewNetworkBlocked, 'count' | 'hosts'>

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
  return (
    <>
      {docPreviewNotices(downloadBlocked, assetFailures, t).map((notice) => (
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
      {blockedRequests ? (
        <DocPreviewNetworkBlockedBanner
          blocked={blockedRequests}
          onOpenExternally={onOpenExternally}
        />
      ) : null}
    </>
  )
}
