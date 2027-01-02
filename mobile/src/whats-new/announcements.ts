import type { AnnouncementEntry } from './announcement'

/** Newest first. An announcement ships in the same build as its feature; what it shows is in announcement-contents. */
export const ANNOUNCEMENTS: readonly AnnouncementEntry[] = [
  { id: 'threads', since: Date.UTC(2026, 11, 31) }
]
