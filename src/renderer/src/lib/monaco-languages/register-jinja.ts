import type * as Monaco from 'monaco-editor'
import { registerPierreLanguage } from './pierre-language-registration'
import { defaultPierreScopeMapper } from './pierre-scope-map'

const blocks = 'if|for|block|macro|call|filter|with|autoescape|raw|trans|set(?![^%]*=)'
const opener = new RegExp(`^\\s*{%[-+]?\\s*(?:${blocks}|else|elif)\\b(?:(?!%}).)*%}\\s*$`)
const closer = /^\s*{%[-+]?\s*(?:end\w+|else|elif)\b/
const blockTag = new RegExp(`^\\s*{%[-+]?\\s*(end)?(${blocks})\\b`)

const configuration: Monaco.languages.LanguageConfiguration = {
  comments: { blockComment: ['{#', '#}'] },
  brackets: [
    ['{{', '}}'],
    ['{%', '%}'],
    ['{#', '#}'],
    ['(', ')'],
    ['[', ']']
  ],
  // Monaco cannot overtype an auto-inserted two-character closing tag.
  autoClosingPairs: [
    { open: '(', close: ')' },
    { open: '[', close: ']' }
  ],
  indentationRules: { increaseIndentPattern: opener, decreaseIndentPattern: closer }
}

const folding: Monaco.languages.FoldingRangeProvider = {
  provideFoldingRanges(model, _context, token) {
    const ranges: Monaco.languages.FoldingRange[] = []
    const stack: { name: string; start: number }[] = []
    for (let i = 1; i <= model.getLineCount() && !token.isCancellationRequested; i++) {
      const line = model.getLineContent(i)
      const tag = blockTag.exec(line)
      if (!tag || (stack.at(-1)?.name === 'raw' && !(tag[1] && tag[2] === 'raw'))) {
        continue
      }
      if (!tag[1]) {
        if (opener.test(line)) {
          stack.push({ name: tag[2], start: i })
        }
      } else if (stack.at(-1)?.name === tag[2]) {
        const { start } = stack.pop()!
        if (i > start + 1) {
          ranges.push({ start, end: i - 1 })
        }
      }
    }
    return ranges
  }
}

export function registerJinjaLanguages(monaco: Pick<typeof Monaco, 'languages'>): void {
  const map = defaultPierreScopeMapper('jinja')
  for (const id of ['jinja', 'jinja-plain']) {
    registerPierreLanguage(monaco, {
      language:
        id === 'jinja'
          ? { id, extensions: ['.j2', '.jinja', '.jinja2'], aliases: ['Jinja', 'jinja2', 'j2'] }
          : { id },
      pierreLang: 'jinja',
      configuration,
      mapTokenName: (name) => (name === 'attribute' ? 'attribute.name.jinja' : map(name)),
      // A mirrored comparison keeps its operator scope inside tags without opening HTML outside.
      prepareLine: id === 'jinja-plain' ? (line) => line.replaceAll('<', '>') : undefined
    })
    monaco.languages.registerFoldingRangeProvider(id, folding)
  }
}
