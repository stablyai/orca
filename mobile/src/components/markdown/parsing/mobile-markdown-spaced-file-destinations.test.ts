import { expect, it } from 'vitest'
import { routeNativeChatHref } from '../../../../../src/shared/native-chat/file-access/native-chat-href-routing'
import { mobileMarkdownImageSources } from '../blocks/mobile-markdown-image-placement'
import { parseMobileMarkdownTree } from './mobile-markdown-tree'

function imagePaths(markdown: string, chat = true): unknown[] {
  return mobileMarkdownImageSources(parseMobileMarkdownTree(markdown, false, chat), () => true).map(
    (source) => routeNativeChatHref(source)
  )
}

it.each([
  ['/Users/ann/Application Support/shot (1).png'],
  ['C:\\Users\\Ann Lee\\.orca\\my shot.png'],
  ['C:\\one two three four five six\\.orca\\shot.png']
])('reads the spaced file path %s in chat only', (path) => {
  expect(imagePaths(`![a](${path})`)).toMatchObject([{ kind: 'file', pathText: path }])
  expect(imagePaths(`![a](${path})`, false)).toEqual([])
})

it('keeps the full Windows image path after a route group in chat', () => {
  expect(
    imagePaths(String.raw`![a](C:\My Repo\app\(auth)\login\page\).png "Login")`)
  ).toMatchObject([{ kind: 'file', pathText: String.raw`C:\My Repo\app\(auth)\login\page).png` }])
})

it('keeps the Markdown rules for titles and definitions', () => {
  expect(imagePaths('![a](/docs/a(b).png "hello)world")')).toMatchObject([
    { pathText: '/docs/a(b).png' }
  ])
  expect(imagePaths('![a]\n\n[a]: /docs/my a).png')).toEqual([])
})
