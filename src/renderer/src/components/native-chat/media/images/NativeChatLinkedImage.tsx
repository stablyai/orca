import { Children, cloneElement, isValidElement, useContext, type ReactNode } from 'react'
import { useNativeChatLinkClick } from '../../links/actions/native-chat-link-click-context'
import { openLinkedImageWebLink } from './NativeChatMarkdownImage'
import { NativeChatMarkdownImageLinkContext } from './native-chat-markdown-image-link-context'
import {
  NativeChatMarkdownImageOwnerContext,
  nativeChatImageFileLinkContext
} from './native-chat-markdown-image-owner'

function NativeChatLinkedImage({
  href,
  customRenderer,
  children
}: {
  href?: string
  customRenderer: boolean
  children: ReactNode
}): React.JSX.Element {
  const owner = useContext(NativeChatMarkdownImageOwnerContext)
  const onLinkClick = useNativeChatLinkClick()
  return (
    <NativeChatMarkdownImageLinkContext.Provider value={href}>
      <span
        data-native-chat-link-href={href}
        onAuxClick={(event) => {
          if (!customRenderer || event.button !== 1 || !href || event.defaultPrevented) {
            return
          }
          event.stopPropagation()
          if (openLinkedImageWebLink(href, nativeChatImageFileLinkContext(owner))) {
            event.preventDefault()
          } else {
            onLinkClick?.(event, href)
          }
        }}
      >
        {children}
      </span>
    </NativeChatMarkdownImageLinkContext.Provider>
  )
}

type MarkdownElementProps = { node?: { tagName: string }; src?: string; children?: ReactNode }

function containsImage(children: ReactNode, isInteractive: (src?: string) => boolean): boolean {
  return Children.toArray(children).some(
    (child) =>
      isValidElement<MarkdownElementProps>(child) &&
      (child.props.node?.tagName === 'img'
        ? isInteractive(child.props.src)
        : containsImage(child.props.children, isInteractive))
  )
}

export function renderNativeChatLinkedImages(
  children: ReactNode,
  href: string | undefined,
  customRenderer: boolean,
  isInteractive: ((src?: string) => boolean) | undefined,
  renderAnchor: (child: ReactNode) => ReactNode
): ReactNode {
  if (!isInteractive || !containsImage(children, isInteractive)) {
    return renderAnchor(children)
  }
  const renderChild = (child: ReactNode): ReactNode => {
    if (!isValidElement<MarkdownElementProps>(child) || !containsImage(child, isInteractive)) {
      return renderAnchor(child)
    }
    if (child.props.node?.tagName === 'img') {
      return (
        <NativeChatLinkedImage href={href} customRenderer={customRenderer}>
          {child}
        </NativeChatLinkedImage>
      )
    }
    return cloneElement(child, {}, Children.map(child.props.children, renderChild))
  }
  return Children.map(children, renderChild)
}
