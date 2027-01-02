import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../../search/settings-search-keywords'

export function getThreadAutoDoneOnTabCloseTitle(t: Translate = translate): string {
  return t('settings.threadAutoDoneOnTabClose.title', 'Move threads to Done when their tab closes')
}

export function getThreadAutoDoneOnTabCloseDescription(t: Translate = translate): string {
  return t(
    'settings.threadAutoDoneOnTabClose.description',
    'Closing an agent terminal or chat tab moves its thread to Done in the Threads sidebar. Off keeps the thread under Closed until you move it.'
  )
}

export function getThreadAutoDoneOnTabCloseSearchKeywords(t?: Translate): string[] {
  return searchKeywords(
    [
      ['settings.threadAutoDoneOnTabClose.keywordThread', 'thread'],
      ['settings.threadAutoDoneOnTabClose.keywordTab', 'tab'],
      ['settings.threadAutoDoneOnTabClose.keywordClose', 'close'],
      ['settings.threadAutoDoneOnTabClose.keywordDone', 'done']
    ],
    t
  )
}

export function getThreadAutoDoneOnTabCloseSearchEntry() {
  return {
    title: getThreadAutoDoneOnTabCloseTitle(),
    description: getThreadAutoDoneOnTabCloseDescription(),
    keywords: getThreadAutoDoneOnTabCloseSearchKeywords()
  }
}
