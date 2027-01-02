import { join } from 'node:path'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import type { BotController } from '../core/bot-controller'
import { BotSharedLessonStore, BotSharedLessons } from './bot-shared-lesson-store'

export function runtimeBotLessons(
  records: Pick<BotController, 'list'>,
  changed: () => void
): BotSharedLessons {
  return new BotSharedLessons({
    store: new BotSharedLessonStore(() =>
      join(getProfileUserDataPath(), 'bot-shared-lessons.json')
    ),
    bots: () => records.list(),
    changed
  })
}
