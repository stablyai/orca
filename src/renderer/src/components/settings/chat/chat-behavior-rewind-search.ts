import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'

export function getChatBehaviorRewindEntries() {
  return {
    rewindCheckpoints: {
      targetSectionId: 'chat-rewind-checkpoints',
      title: translate(
        'components.settings.nativeChat.rewindCheckpointsTitle',
        'Pre-turn Git rewind checkpoints'
      ),
      description: translate(
        'components.settings.nativeChat.rewindCheckpointsCopy',
        'Save a Git snapshot before each turn so Rewind can also restore workspace files. Turn off globally or per project for repositories with many untracked files.'
      ),
      keywords: searchKeywords([
        ['components.settings.nativeChat.rewindCheckpointsSearchRewind', 'rewind'],
        ['components.settings.nativeChat.rewindCheckpointsSearchCheckpoint', 'checkpoint'],
        ['components.settings.nativeChat.rewindCheckpointsSearchSnapshot', 'snapshot'],
        ['components.settings.nativeChat.rewindCheckpointsSearchGit', 'git']
      ])
    }
  }
}
