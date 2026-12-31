import type { Announcement } from './announcement'
import { threadsAnnouncement } from './threads/threads-announcement'

/** By entry id. Only Home reaches this: another screen importing it would split the page's shared files. */
export const ANNOUNCEMENT_CONTENTS: Readonly<Partial<Record<string, Announcement>>> = {
  threads: threadsAnnouncement
}
