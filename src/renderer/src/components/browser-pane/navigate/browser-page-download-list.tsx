import type { BrowserDownloadState } from './browser-download-progress'
import { BrowserPageDownloadRow } from './browser-page-download-row'

export function BrowserPageDownloadList({
  visibleDownloads,
  onOpenDownloadedFile,
  onShowDownloadedFile,
  onDismissDownload
}: {
  visibleDownloads: BrowserDownloadState[]
  onOpenDownloadedFile: (download: BrowserDownloadState) => void
  onShowDownloadedFile: (download: BrowserDownloadState) => void
  onDismissDownload: (downloadId: string) => void
}): React.JSX.Element | null {
  if (visibleDownloads.length === 0) {
    return null
  }

  return (
    <div className="border-b border-border/60 bg-background">
      <div className="scrollbar-sleek flex max-h-36 flex-col gap-1 overflow-y-auto">
        {visibleDownloads.map((download) => (
          <BrowserPageDownloadRow
            key={download.downloadId}
            download={download}
            onOpen={onOpenDownloadedFile}
            onShow={onShowDownloadedFile}
            onDismiss={onDismissDownload}
          />
        ))}
      </div>
    </div>
  )
}
