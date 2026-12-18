import { expect, it } from 'vitest'
import { visit } from 'unist-util-visit'
import { routeNativeChatHref } from '../../../../../../shared/native-chat/file-access/native-chat-href-routing'
import { parseMarkdownPreviewDocument } from './markdown-preview-document-tree'

it('preserves reply file destinations through the preview sanitizer without permitting unsafe schemes', () => {
  const markdown = [
    'Read [the report][report] and [unsafe](javascript:alert%281%29).',
    '',
    '[report]: sandbox:/tmp/report.md#L4'
  ].join('\n')
  const { tree } = parseMarkdownPreviewDocument(markdown, true)
  const destinations: (string | undefined)[] = []
  visit(tree, 'element', (node) => {
    if (node.tagName === 'a') {
      destinations.push(typeof node.properties.href === 'string' ? node.properties.href : undefined)
    }
  })
  expect(destinations).toEqual(['#orca-native-chat-file=%2Ftmp%2Freport.md%3A4', undefined])
  expect(routeNativeChatHref(destinations[0])).toEqual({
    kind: 'file',
    pathText: '/tmp/report.md:4',
    line: null,
    column: null
  })
})
