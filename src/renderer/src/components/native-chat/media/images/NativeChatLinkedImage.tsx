import { useContext, type ReactNode } from 'react'
import { openLinkedImageWebLink } from './NativeChatMarkdownImage'
import { NativeChatMarkdownImageLinkContext } from './native-chat-markdown-image-link-context'
import {
  NativeChatMarkdownImageOwnerContext,
  nativeChatImageFileLinkContext
} from './native-chat-markdown-image-owner'

export function NativeChatLinkedImage({
  href,
  customRenderer,
  children
}: {
  href?: string
  customRenderer: boolean
  children: ReactNode
}): React.JSX.Element {
  const owner = useContext(NativeChatMarkdownImageOwnerContext)
  return (
    <NativeChatMarkdownImageLinkContext.Provider value={href}>
      <span
        data-native-chat-link-href={href}
        onAuxClick={(event) => {
          if (
            customRenderer &&
            event.button === 1 &&
            href &&
            openLinkedImageWebLink(href, nativeChatImageFileLinkContext(owner))
          ) {
            event.preventDefault()
            event.stopPropagation()
          }
        }}
      >
        {children}
      </span>
    </NativeChatMarkdownImageLinkContext.Provider>
  )
}
