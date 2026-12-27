import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { Progress } from '@/components/ui/progress'
import { formatBytes } from '../../../../../shared/text/format-bytes'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import {
  createDownloadTransferRate,
  formatDownloadElapsed,
  formatDownloadRemaining
} from './download-transfer-rate'

const PROGRESS_RENDER_INTERVAL_MS = 100
const CLOCK_INTERVAL_MS = 1_000
// Why: one 384 KB chunk takes this long at about 26 KB/s, so slow links that still move are not called stalled.
const NO_DATA_NOTICE_MS = 15_000

let nextDownloadToastId = 0

export type DownloadProgressToast = {
  signal: AbortSignal
  update: (receivedBytes: number) => void
  close: () => void
}

/** One loading toast per download, updated in place, whose Cancel aborts the transfer. */
export function showDownloadProgressToast(
  fileName: string,
  totalBytes: Promise<number | null>
): DownloadProgressToast {
  const id = `runtime-file-download:${nextDownloadToastId++}`
  const controller = new AbortController()
  let total: number | null = null
  let received = 0
  const startedAt = performance.now()
  const rate = createDownloadTransferRate(startedAt)
  let receivedAt = startedAt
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
    renderedAt = performance.now()
    toast.loading(
      translate('files.download.progress.title', 'Downloading {{name}}…', { name: fileName }),
      {
        id,
        description: (
          <DownloadProgressDetail
            received={received}
            total={total}
            bytesPerSecond={rate.bytesPerSecond()}
            elapsedMs={renderedAt - startedAt}
            idleMs={renderedAt - receivedAt}
          />
        ),
        action: {
          label: translate('files.download.progress.cancel', 'Cancel'),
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
  // Why: elapsed time and the no-data notice must advance while no chunk arrives.
  const stopClock = installWindowVisibilityInterval({ run: render, intervalMs: CLOCK_INTERVAL_MS })
  controller.signal.addEventListener('abort', stopClock, { once: true })
  void totalBytes.then((bytes) => {
    total = bytes
    render()
  })

  return {
    signal: controller.signal,
    update: (receivedBytes) => {
      if (receivedBytes > received) {
        receivedAt = performance.now()
        rate.record(receivedAt, receivedBytes)
      }
      received = receivedBytes
      // Why: a monotonic clock; a wall-clock step back would hold every update behind one far timer.
      const wait = PROGRESS_RENDER_INTERVAL_MS - (performance.now() - renderedAt)
      if (wait <= 0) {
        render()
      } else if (trailingRender === undefined) {
        // Why: a slow next chunk would otherwise leave the last throttled byte count unshown.
        trailingRender = setTimeout(render, wait)
      }
    },
    close: () => {
      closed = true
      stopClock()
      clearTimeout(trailingRender)
      toast.dismiss(id)
    }
  }
}

function DownloadProgressDetail({
  received,
  total,
  bytesPerSecond,
  elapsedMs,
  idleMs
}: {
  received: number
  total: number | null
  bytesPerSecond: number | null
  elapsedMs: number
  idleMs: number
}): React.JSX.Element {
  const t = useTranslate()
  const percent = total ? Math.min(100, Math.round((received / total) * 100)) : null
  const size =
    total === null ? formatBytes(received) : `${formatBytes(received)} / ${formatBytes(total)}`
  const elapsed = t('files.download.progress.elapsed', '{{duration}} elapsed', {
    duration: formatDownloadElapsed(elapsedMs)
  })
  // Why: the last speed and estimate no longer hold once data stops arriving.
  const stalled = idleMs >= NO_DATA_NOTICE_MS
  const speed = stalled || bytesPerSecond === null ? null : `${formatBytes(bytesPerSecond)}/s`
  let outlook: string | null = null
  if (stalled) {
    outlook = t('files.download.progress.noData', 'No data for {{duration}}', {
      duration: formatDownloadElapsed(idleMs)
    })
  } else if (bytesPerSecond !== null && total !== null && total > received) {
    outlook = t('files.download.progress.remaining', '~{{duration}} remaining', {
      duration: formatDownloadRemaining(((total - received) / bytesPerSecond) * 1000)
    })
  }
  return (
    <div className="flex w-full flex-col gap-1.5">
      <div className="flex flex-col tabular-nums">
        <span>{[size, speed].filter(Boolean).join(' · ')}</span>
        <span>{[elapsed, outlook].filter(Boolean).join(' · ')}</span>
      </div>
      {percent === null ? null : <Progress value={percent} className="h-1.5" />}
    </div>
  )
}
