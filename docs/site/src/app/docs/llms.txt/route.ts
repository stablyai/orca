import { source } from '@/lib/source'
import { getDocRawMarkdownPath } from '@/lib/docs-metadata'

const SITE_URL = 'https://orca.dev'

export const dynamic = 'force-static'

export function GET(): Response {
  const pages = source.getPages()
  const lines: string[] = [
    '# Orca Documentation',
    '',
    '> Orca is the open-source Agent Development Environment (ADE) for running Claude Code, Codex, Gemini CLI, Cursor CLI, and other coding agents side by side in isolated git worktrees.',
    '',
    `Canonical site: ${SITE_URL}/docs`,
    `Source repository: https://github.com/stablyai/orca/tree/main/docs/site`,
    '',
    '## All documentation pages',
    ''
  ]

  for (const page of pages) {
    const rawPath = getDocRawMarkdownPath(page.slugs)
    const desc = page.data.description ? `: ${page.data.description}` : ''
    lines.push(
      `- [${page.data.title}](${SITE_URL}${page.url})${desc} ([raw markdown](${SITE_URL}${rawPath}))`
    )
  }

  return new Response(`${lines.join('\n')}\n`, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=3600, stale-while-revalidate=86400'
    }
  })
}
