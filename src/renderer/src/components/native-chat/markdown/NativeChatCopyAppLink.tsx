import type { ReactNode } from 'react'
import type { ExtraProps } from 'react-markdown'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { copyAppLink, copyOnlyAppLinkLabel, isCopyOnlyAppLink } from '@/lib/clipboard/copy-app-link'
import { NativeChatMarkdownImageLinkContext } from '../media/images/native-chat-markdown-image-link-context'
import { NATIVE_CHAT_COPY_APP_LINK_PROPERTY } from './native-chat-markdown-file-destinations'

export function renderNativeChatCopyAppLink(
  { node, children }: ExtraProps & { children?: ReactNode },
  renderImages: boolean
): ReactNode {
  const uri = node?.properties[NATIVE_CHAT_COPY_APP_LINK_PROPERTY]
  if (typeof uri !== 'string' || !isCopyOnlyAppLink(uri)) {
    return null
  }
  return (
    <NativeChatCopyAppLink copyUri={uri}>
      {renderImages ? (
        children
      ) : (
        <NativeChatMarkdownImageLinkContext.Provider value={uri}>
          {children}
        </NativeChatMarkdownImageLinkContext.Provider>
      )}
    </NativeChatCopyAppLink>
  )
}

function NativeChatCopyAppLink({ copyUri, children }: { copyUri: string; children: ReactNode }) {
  const t = useTranslate()
  return (
    <>
      {children}{' '}
      <Button
        type="button"
        variant="link-underlined"
        size="inlineText"
        title={copyUri}
        onClick={() => void copyAppLink(copyUri)}
      >
        {copyOnlyAppLinkLabel(t)}
      </Button>
    </>
  )
}
