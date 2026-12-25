import { flushPureClientDesktopOverlays } from '@/runtime/workspace-layout/server/pure-client-freeze-controller'

let flushSessionWrite: () => Promise<void> = () => Promise.resolve()

export function registerSessionWriteFlush(flush: () => Promise<void>): void {
  flushSessionWrite = flush
}

/** Hands main every open tab's unsaved text now, instead of after the usual delay. */
export async function saveOpenDraftsNow(): Promise<void> {
  flushPureClientDesktopOverlays()
  await flushSessionWrite()
}
