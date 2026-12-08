import { Marked } from 'marked'

export const knowledgeMarkdown = new Marked({
  gfm: true,
  async: false,
  extensions: [
    {
      name: 'wikilink',
      level: 'inline',
      start: (text) => text.indexOf('[['),
      tokenizer(text) {
        const match = /^\[\[([^\]\n|]+)(?:\|([^\]\n]+))?\]\]/.exec(text)
        return match
          ? {
              type: 'wikilink',
              raw: match[0],
              target: match[1]!.trim(),
              label: (match[2] ?? match[1]!).trim()
            }
          : undefined
      }
    }
  ]
})

export function boundedKnowledgeMarkdown(body: string): string {
  let lines = 0
  return body
    .split('\n')
    .map((line) => {
      if (!line.trim()) {
        lines = 0
      } else if (++lines > 10000) {
        lines = 1
        return `\n${line}`
      }
      return line
    })
    .join('\n')
}
