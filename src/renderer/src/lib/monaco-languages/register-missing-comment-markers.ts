import type * as Monaco from 'monaco-editor'

// Why: Monaco's built-in configs for these have no comment marker, so Toggle Line Comment did nothing.
const MISSING_COMMENT_MARKERS: Record<string, Monaco.languages.CommentRule> = {
  dockerfile: { lineComment: '#' },
  julia: { lineComment: '#', blockComment: ['#=', '=#'] },
  liquid: { blockComment: ['{% comment %}', '{% endcomment %}'] },
  tcl: { lineComment: '#' }
}

export function registerMissingCommentMarkers(monaco: Pick<typeof Monaco, 'languages'>): void {
  for (const [language, comments] of Object.entries(MISSING_COMMENT_MARKERS)) {
    monaco.languages.setLanguageConfiguration(language, { comments })
  }
}
