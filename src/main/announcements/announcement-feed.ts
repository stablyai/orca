import { app, ipcMain } from 'electron'
import {
  matchesAnnouncementAudience,
  parseAnnouncementFeed,
  type AnnouncementFeedResult
} from '#shared/announcements/remote-announcement'
import type { IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import { mainSessionFetch } from '../network/main-session-fetch'
import { readFetchResponseJsonWithinLimit } from '#shared/network/fetch-response-body'
import { getActiveTeamRules } from '../orca-profiles/cloud-auth/active-team-capabilities'
import { allowsPublicFeed } from './announcement-access'

const MAX_FEED_BYTES = 256 * 1024
const FEED_URL = 'https://orca.dev/whats-new/announcements.json'

/** Development builds can preview a feed before it is published. */
function feedUrl(): string {
  return (!app.isPackaged && process.env.ORCA_ANNOUNCEMENTS_URL) || FEED_URL
}

async function readFeed(): Promise<AnnouncementFeedResult> {
  try {
    const res = await mainSessionFetch(feedUrl(), {
      signal: AbortSignal.timeout(5000),
      beforeSend: () => {
        if (!allowsPublicFeed()) {
          throw new Error('Announcement access changed')
        }
      }
    })
    if (!res.ok) {
      await res.body?.cancel()
      return res.status === 404 || res.status === 410 ? null : 'retry'
    }
    const json = await readFetchResponseJsonWithinLimit(res, MAX_FEED_BYTES, {
      structuralTokens: 16_384,
      nestingDepth: 16
    })
    const feed = parseAnnouncementFeed(json)
    const here = { version: app.getVersion(), platform: process.platform }
    return feed?.filter((announcement) => matchesAnnouncementAudience(announcement, here)) ?? null
  } catch {
    return 'retry'
  }
}

export function registerAnnouncementHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  // Concurrent callers share one request.
  let pending: Promise<AnnouncementFeedResult> | undefined
  ipc.handle('announcements:list', async () => {
    // Native policy can finish loading after renderer auth. Keep the next regular check.
    if (!getActiveTeamRules()) {
      return []
    }
    if (!allowsPublicFeed()) {
      return null
    }
    pending ??= readFeed().finally(() => {
      pending = undefined
    })
    const feed = await pending
    return allowsPublicFeed() ? feed : null
  })
}
