import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import type { ChatSplitReference } from './chat-split-reference'

export function ChatSplitReplacementLabel({
  reference,
  number
}: {
  reference: ChatSplitReference | null
  number: number
}): React.JSX.Element {
  const t = useTranslate()
  const title = useAppStore((state) => {
    const tab =
      reference &&
      state.unifiedTabsByWorktree[reference.worktreeId]?.find(
        (tab) => tab.id === reference.tabId && tab.entityId === reference.sessionId
      )
    return tab ? tab.customLabel || tab.generatedLabel || tab.label : null
  })
  return (
    <>
      {t('chatSplit.replacePanel', 'Replace panel {{number}}: {{chat}}', {
        number,
        chat: title || t('chatSplit.emptyPanel', 'Empty panel')
      })}
    </>
  )
}
