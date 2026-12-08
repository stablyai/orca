import type { ProfileStateWriteWorkerClient } from './profile-state-writer-worker-client'
import { LEGACY_DOCUMENT_REFRESH_INTERVAL_MS } from '../document-parts/profile-state-legacy-document-refresh'

export class ProfileStateIdleWriterStop {
  private timer: ReturnType<typeof setTimeout> | undefined
  private lastLegacyRefreshAt = Date.now()

  constructor(
    private readonly options: {
      delay: () => number | undefined
      getWriter: () => ProfileStateWriteWorkerClient | null
      shouldSchedule: () => boolean
      stop: (writer: ProfileStateWriteWorkerClient) => void
    }
  ) {}

  get pending(): boolean {
    return this.timer !== undefined
  }

  scheduleAfterReady(): void {
    void this.options.getWriter()?.ready.then(
      () => this.schedule(),
      () => {}
    )
  }

  schedule(): void {
    const delay = this.options.delay()
    if (
      delay === undefined ||
      this.timer ||
      this.options.shouldSchedule() ||
      !this.options.getWriter()
    ) {
      return
    }
    this.timer = setTimeout(() => {
      this.timer = undefined
      const writer = this.options.getWriter()
      if (writer) {
        this.options.stop(writer)
      }
    }, delay)
    this.timer.unref?.()
  }

  cancel(): void {
    clearTimeout(this.timer)
    this.timer = undefined
  }

  close(
    writer: ProfileStateWriteWorkerClient,
    canStop: () => boolean,
    onClosed: (revision: number) => void
  ): Promise<void> | undefined {
    const refreshLegacy =
      Date.now() - this.lastLegacyRefreshAt >= LEGACY_DOCUMENT_REFRESH_INTERVAL_MS
    return closeIdleProfileStateWriter(writer, canStop, refreshLegacy, (revision, refreshed) => {
      if (refreshed) {
        this.lastLegacyRefreshAt = Date.now()
      }
      onClosed(revision)
    })
  }
}

export function closeIdleProfileStateWriter(
  writer: ProfileStateWriteWorkerClient,
  canStop: () => boolean,
  refreshLegacyDocuments: boolean,
  onClosed: (revision: number, refreshedLegacy: boolean) => void
): Promise<void> | undefined {
  if (!canStop()) {
    return undefined
  }
  let revision: number
  try {
    writer.assertWritable()
    revision = writer.acknowledgedRevision
  } catch {
    return undefined
  }
  return writer.close({ refreshLegacyDocuments }).then(
    () => onClosed(revision, refreshLegacyDocuments),
    () => onClosed(revision, false)
  )
}
