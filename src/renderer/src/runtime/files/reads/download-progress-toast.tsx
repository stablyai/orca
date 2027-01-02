import { toast } from 'sonner'
import { Progress } from '@/components/ui/progress'
import { translate } from '@/i18n/i18n'
import { formatBytes } from '#shared/text/format-bytes'

const RENDER_INTERVAL_MS = 100

let nextDownloadToastId = 0

/** One loading toast per download, updated in place, whose Cancel aborts `signal`. */
export function showDownloadProgressToast(
  fileName: string,
  totalBytes?: Promise<number | null>
): {
  signal: AbortSignal
  update: (receivedBytes: number, currentTotalBytes?: number) => void
  close: () => void
} {
  const id = `runtime-file-download:${nextDownloadToastId++}`
  const controller = new AbortController()
  let total: number | null = null
  let received = 0
  let renderedAt = 0
  let closed = false
  let trailingRender: ReturnType<typeof setTimeout> | undefined

  const render = (): void => {
    clearTimeout(trailingRender)
    trailingRender = undefined
    // Why: a late size or chunk must not reopen a toast that Cancel or completion closed.
    if (closed || controller.signal.aborted) {
      return
    }
    // Why: a wall clock set back mid-download would hold every later update.
    renderedAt = performance.now()
    toast.loading(
      translate('files.download.progress.title', 'Downloading {{name}}…', { name: fileName }),
      {
        id,
        description: <DownloadProgressDetail received={received} total={total} />,
        action: {
          label: translate('common.cancel', 'Cancel'),
          onClick: () => {
            if (!closed) {
              controller.abort()
            }
          }
        }
      }
    )
  }

  render()
  void totalBytes?.then((bytes) => {
    total = bytes
    render()
  })

  return {
    signal: controller.signal,
    update: (receivedBytes, currentTotalBytes) => {
      received = receivedBytes
      // Why: a file can grow while it downloads.
      total = currentTotalBytes ?? total
      const wait = RENDER_INTERVAL_MS - (performance.now() - renderedAt)
      if (wait <= 0) {
        render()
      } else {
        // Why: a slow next chunk would otherwise leave the last throttled count unshown.
        trailingRender ??= setTimeout(render, wait)
      }
    },
    close: () => {
      closed = true
      clearTimeout(trailingRender)
      toast.dismiss(id)
    }
  }
}

function DownloadProgressDetail({
  received,
  total
}: {
  received: number
  total: number | null
}): React.JSX.Element {
  // A host can report less than it sends, such as 0 for a procfs file.
  const knownTotal = total !== null && received <= total ? total : null
  return (
    <div className="flex w-full flex-col gap-1.5">
      <span className="tabular-nums">
        {knownTotal === null
          ? formatBytes(received)
          : `${formatBytes(received)} / ${formatBytes(knownTotal)}`}
      </span>
      {knownTotal ? (
        <Progress value={Math.floor((received / knownTotal) * 100)} className="h-1.5" />
      ) : null}
    </div>
  )
}
