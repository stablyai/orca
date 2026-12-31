import type { Announcement } from '../announcement'
import { ThreadsScene } from './ThreadsScene'

export const threadsAnnouncement: Announcement = {
  art: require('../../../assets/whats-new/threads.webp'),
  Scene: ThreadsScene,
  pages: [
    {
      id: 'list',
      title: (t) => t('whatsNew.threads.listTitle', 'Threads, now on your phone'),
      body: (t) =>
        t(
          'whatsNew.threads.listBody',
          'Every chat from every computer in one list. The ones that need you are on top.'
        ),
      ms: 5500
    },
    {
      id: 'done',
      title: (t) => t('whatsNew.threads.doneTitle', 'Swipe when you’re finished'),
      body: (t) =>
        t(
          'whatsNew.threads.doneBody',
          'Swipe a thread left to mark it done and close its tab. Try it on this one.'
        ),
      ms: 7500
    },
    {
      id: 'snooze',
      title: (t) => t('whatsNew.threads.snoozeTitle', 'Snooze it for later'),
      body: (t) =>
        t(
          'whatsNew.threads.snoozeBody',
          'It comes back at the time you pick, or sooner if it needs you.'
        ),
      ms: 6000
    }
  ],
  action: { label: (t) => t('whatsNew.threads.open', 'Open Threads'), tab: 'agents' }
}
