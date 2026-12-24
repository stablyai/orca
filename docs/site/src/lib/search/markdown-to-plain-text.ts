const CODE_TOKEN_PATTERN = /\0(\d+)\0/g

export function markdownToPlainText(value: string): string {
  const codeSpans: string[] = []
  return value
    .replace(/(`+)([\s\S]*?)\1/g, (_match, _ticks, code: string) => {
      codeSpans.push(code)
      return `\0${codeSpans.length - 1}\0`
    })
    .replace(/!?\[([^\]]*)\]\((?:\\[\s\S]|[^)\\])*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2')
    .replace(/(^|[^\w])\*([^\s*](?:[^*]*?\S)?)\*(?!\w)/g, '$1$2')
    .replace(/(^|[^\w])_([^\s_](?:[^_]*?\S)?)_(?!\w)/g, '$1$2')
    .replace(/^\s*\|?(?:\s*:?-{2,}:?\s*\|)+(?:\s*:?-{2,}:?)?\s*$/gm, '')
    .replace(/^\s*\||(?<!\\)\|\s*$/gm, '')
    .replace(/\s*(?<!\\)\|\s*/g, ' · ')
    .replace(/\\([\\`*_[\]{}()#+.!_>~|-])/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(CODE_TOKEN_PATTERN, (_match, index: string) => codeSpans[Number(index)] ?? '')
    .replace(/\s+/g, ' ')
    .trim()
}
