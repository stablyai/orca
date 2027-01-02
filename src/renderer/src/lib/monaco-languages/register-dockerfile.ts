import type * as Monaco from 'monaco-editor'

type MonarchLanguage = Monaco.languages.IMonarchLanguage

// Monaco ends an instruction at a comment between its lines, so the lines below it lose their colors.
function withCommentsInInstructions(language: MonarchLanguage): MonarchLanguage {
  const { arguments: args, stringBody, dblStringBody } = language.tokenizer
  const comment: Monaco.languages.IMonarchLanguageRule = [/^\s*#.*$/, 'comment']
  // Without a `\` after it, an escaped quote or a variable at the end of a line also ends the instruction.
  const lastInLine: Monaco.languages.IMonarchLanguageRule[] = [
    [/\\["']$/, 'string.escape', '@popall'],
    [/@variable$/, 'variable', '@popall']
  ]
  return {
    ...language,
    tokenizer: {
      ...language.tokenizer,
      arguments: [comment, ...args],
      stringBody: [comment, ...lastInLine, ...stringBody],
      dblStringBody: [comment, ...lastInLine, ...dblStringBody]
    }
  }
}

export function registerDockerfileLanguage(monaco: {
  languages: Pick<typeof Monaco.languages, 'registerTokensProviderFactory'>
}): void {
  // A later factory replaces the one Monaco's own Dockerfile contribution registered.
  monaco.languages.registerTokensProviderFactory('dockerfile', {
    create: async () => {
      const { language } =
        await import('monaco-editor/esm/vs/basic-languages/dockerfile/dockerfile.js')
      return withCommentsInInstructions(language)
    }
  })
}
