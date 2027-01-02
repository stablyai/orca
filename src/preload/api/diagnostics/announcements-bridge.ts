import { ipcRenderer } from 'electron'
import type { AnnouncementFeedResult } from '#shared/announcements/remote-announcement'

export const announcementsApi = {
  /** Null (nothing published) and `retry` both mean back off. An empty list is a healthy feed. */
  list: (): Promise<AnnouncementFeedResult> => ipcRenderer.invoke('announcements:list')
}
