import type { PhrasingContent, RootContent } from 'mdast'
import { Fragment, type ReactNode } from 'react'
import { View } from 'react-native'
import {
  authoredNativeChatLinkUrl,
  isDetectedNativeChatPathLink
} from '../../../../../src/shared/native-chat/file-access/native-chat-file-link-tree'
import { nativeChatMediaPath } from '../../../../../src/shared/native-chat/media/native-chat-inline-media'
import type { MarkdownBlockContext } from './mobile-markdown-blocks'

/** The audio and video files a paragraph's authored links and images name, each once. */
export function mobileMarkdownMediaPaths(node: RootContent): string[] {
  const paths = new Set<string>()
  function visit(children: readonly PhrasingContent[]): void {
    for (const child of children) {
      if (
        (child.type === 'link' || child.type === 'image') &&
        !isDetectedNativeChatPathLink(child)
      ) {
        const path = nativeChatMediaPath(authoredNativeChatLinkUrl(child) ?? child.url)
        if (path) {
          paths.add(path)
        }
      }
      if ('children' in child) {
        visit(child.children)
      }
    }
  }
  if (node.type === 'paragraph') {
    visit(node.children)
  }
  return [...paths]
}

/** A drawn block, with players under it for the audio and video files it names. */
export function withMedia(
  block: ReactNode,
  node: RootContent,
  key: number,
  { renderMedia, styles }: MarkdownBlockContext
): ReactNode {
  const paths = renderMedia ? mobileMarkdownMediaPaths(node) : []
  return renderMedia && paths.length > 0 ? (
    <View key={key} style={styles.imageParagraph}>
      {block}
      {paths.map((path) => (
        <Fragment key={path}>{renderMedia(path)}</Fragment>
      ))}
    </View>
  ) : (
    block
  )
}
