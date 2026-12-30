import type { PairedServerAskCard } from '../../../../../../src/shared/rpc-contract/paired-server-asks-params'
import type { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { MobileNativeChatPermission } from './MobileNativeChatPermission'
import type { MobileNativeChatCollapsedPrompt } from './MobileNativeChatPromptStrip'
import { pairedServerAskPrompt } from './paired-server-ask-prompt'
import type { MobilePairedServerAsks } from './use-mobile-paired-server-asks'

/** A paired server's ask on the chat's approval card; folding gives the input back. */
export function pairedServerAskSlot(
  asks: MobilePairedServerAsks,
  card: PairedServerAskCard,
  folded: string | null,
  setFolded: (key: string | null) => void,
  t: ReturnType<typeof useMobileTranslation>,
  notice?: string | null
): { card: React.JSX.Element | null; strip: MobileNativeChatCollapsedPrompt | null } {
  const prompt = pairedServerAskPrompt(card, t)
  if (folded === card.messageId) {
    return { card: null, strip: { title: prompt.title, expand: () => setFolded(null) } }
  }
  return {
    strip: null,
    card: (
      <MobileNativeChatPermission
        key={card.messageId}
        permission={prompt}
        notice={notice}
        hideCollapseFooter={card.kind === 'server_access'}
        onRespond={async (send) => {
          const option = prompt.options.find((candidate) => candidate.send === send)
          return option ? asks.answer(card, option.send) : false
        }}
        onCollapse={() => setFolded(card.messageId)}
      />
    )
  }
}
