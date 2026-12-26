import MarkdownIt from 'markdown-it'
import cjkFriendly from 'markdown-it-cjk-friendly'
import footnote from 'markdown-it-footnote'
import { mobileMarkdownMath } from '../math/mobile-markdown-math'
import { endLinkifyUrlsAtProsePunctuation } from './markdown-linkify-prose-boundary'
import { mobileMarkdownGitHubStrikethrough } from './mobile-markdown-strikethrough'
import { mobileMarkdownUnknownTags } from './mobile-markdown-unknown-tags'
import { mobileMarkdownWindowsPaths } from './mobile-markdown-windows-paths'

// Like desktop and GitHub, support only reference-style footnotes. Pandoc's ^[...] eats regex classes like ^[0-9] and x^[2].
const parser = (): MarkdownIt =>
  new MarkdownIt({ html: true, linkify: true })
    .use(footnote)
    .disable('footnote_inline')
    .use(cjkFriendly)
    .use(mobileMarkdownMath)
    .use(mobileMarkdownWindowsPaths)
    .use(mobileMarkdownUnknownTags)
    .use(mobileMarkdownGitHubStrikethrough)
export const markdown = parser()
// Every href parses as a link, file: included; routeMarkdownHref decides what a tap opens.
markdown.validateLink = () => true
endLinkifyUrlsAtProsePunctuation(markdown.linkify)
// Like desktop's GFM autolinks, a host without a scheme links only after `www.`, so README.md and
// setup.py stay words. linkify-it's fuzzyLink: false would drop www. links too.
const linkifyMatch = markdown.linkify.match.bind(markdown.linkify)
markdown.linkify.match = (text) =>
  (linkifyMatch(text) ?? []).filter((link) => link.schema !== '' || /^www\./i.test(link.raw))
// Reads what an HTML block became: its indentation was the HTML's, never code.
const { validateLink, linkify } = markdown
export const htmlMarkdown = Object.assign(parser().disable('code'), { validateLink, linkify })
