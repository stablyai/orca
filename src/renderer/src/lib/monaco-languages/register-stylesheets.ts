import type * as Monaco from 'monaco-editor'

type MonarchLanguage = Monaco.languages.IMonarchLanguage

// Monaco tells a property from a selector by what follows the colon on its line, so `transition:` alone was
// a selector. Only a name that starts its line counts: `@media (min-width:` can also end in a colon.
function withValuesOnNextLine(
  language: MonarchLanguage,
  state: 'root' | 'selectorbody',
  valueRules: Monaco.languages.IMonarchLanguageRule[]
): MonarchLanguage {
  return {
    ...language,
    tokenizer: {
      ...language.tokenizer,
      [state]: [
        [/^\s*(?:[\w*-]|\\.)+\s*:$/, 'attribute.name', '@valueOnNextLine'],
        ...language.tokenizer[state]
      ],
      valueOnNextLine: [
        // The value is not written yet: the next line is another declaration or opens a block.
        [
          /^(?=\s*(?:[\w$@*-]|\\.)+\s*:(?:\s|$|(?<!progid:)(?!\/\/)[^;{}]*;)|\s*@(?:include|extend)\b|(?:.*[^#@])?\{)/,
          { token: '', next: '@pop' }
        ],
        ...valueRules
      ]
    }
  }
}

// An unclosed quote ends with its line.
const unclosedString: Monaco.languages.IMonarchLanguageRule = [
  /"(?:[^"\\]|\\.)*$|'(?:[^'\\]|\\.)*$/,
  'string'
]

const cssValue: Monaco.languages.IMonarchLanguageRule[] = [
  unclosedString,
  { include: '@rulevalue' }
]

// Monaco's CSS expects only declarations in a block, so the `}` of a rule inside it closed the block too.
function withRulesInBlocks(language: MonarchLanguage): MonarchLanguage {
  return {
    ...language,
    tokenizer: {
      ...language.tokenizer,
      // Monaco reads the `\[` of `.w-\[10px\]` as the start of an attribute.
      selector: [[/(?:\\.[\w-]*)+/, 'tag'], ...language.tokenizer.selector],
      selectorbody: [
        // A condition, as in `@container (min-width: 40em)`, is not a declaration.
        [/(\()(\s*[\w-]+\s*:)/, ['', 'tag']],
        [/\(\s*$/, '', '@conditionOnNextLine'],
        // Nor is a name whose line opens a block, as in `a:not([title="a;b"]) {`.
        [
          /(?!--)[\w-]+\s*:(?=(?:[^;{}/"']|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\/\*(?:[^*]|\*(?!\/))*\*\/|\/(?!\*))*\{)/,
          'tag'
        ],
        // Monaco's names cannot hold the `_` of `--_size` or the `*` of `--color-*`.
        [/--(?!-)[\w*-]+\s*:(?=\s|\d|[^{;}]*[;}])/, 'attribute.name', '@rulevalue'],
        // Nor does it expect a brace in a string, as in `content:"{";`.
        [
          /[\w-]+:(?=(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')\s*[;}])/,
          'attribute.name',
          '@rulevalue'
        ],
        ...language.tokenizer.selectorbody,
        [
          /[@](?:apply\b|[\w-]+(?=(?:[^;{}/"'@]|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\/(?!\*))*;))/,
          'keyword',
          '@statement'
        ],
        [/[@](?:-\w+-)?keyframes\b/, 'keyword', '@keyframesInBlock'],
        [/[@](?:charset|import|namespace)\b/, 'keyword'],
        // Until its `;` is written, `color:red` is not a selector either.
        [
          /^\s*[\w-]+:(?!(?:-(?:webkit|moz|ms)-)?(?:active|after|any|autofill|before|blank|buffering|checked|current|defined|dir|disabled|empty|enabled|first-|focus|focusring|full|fullscreen|future|global|has|heading|host|hover|in|indeterminate|input|interest|invalid|is|lang|last-|link|local-link|modal(?!-)|muted|not(?=\()|nth|only|out|past|picture|placeholder|playing|popover|read|required|root|scope|seeking|stalled|state|target|user|valid|visited|volume|where)\b|(?:default|open|optional|paused)(?:\s*[,>+~]|[:.#[]))[^\s\d:;{}](?:[^;{}/]|\/(?!\*))*$/,
          ''
        ],
        [/\[(?=[^\]]*$)/, 'delimiter.bracket'],
        unclosedString,
        [/url(?:-prefix)?\((?=[^)]*$)/, 'attribute.value'],
        [/&/, 'tag'],
        { include: '@selector' }
      ],
      conditionOnNextLine: [
        { include: '@comments' },
        [/[\w-]+\s*:(?=[^;{}]*(?:\{|$))/, 'tag', '@pop'],
        [/(?=\S)/, { token: '', next: '@pop' }]
      ],
      // Neither may take the lines below while it is unfinished.
      statement: [
        [/^(?=\s*(?:@|[\w*-]+\s*:(?:\s|$)|.*\{))/, { token: '', next: '@pop' }],
        unclosedString,
        [/[\w-]+\((?=[^)]*$)/, 'attribute.value'],
        { include: '@rulevalue' }
      ],
      keyframesInBlock: [
        [/^(?=\s*[^\s{])/, { token: '', next: '@pop' }],
        { include: '@keyframedeclaration' }
      ]
    }
  }
}

// Monaco's SCSS knows `@warn` and `@debug` but not `@error`, so `size: "` in a message opened a string.
function withErrorMessages(language: MonarchLanguage): MonarchLanguage {
  const error = /[@]error(?![\w-])/
  return {
    ...language,
    tokenizer: {
      ...language.tokenizer,
      selector: [
        [error, { token: 'keyword', next: '@errorMessage' }],
        ...language.tokenizer.selector
      ],
      // Monaco already reads strings here.
      functionbody: [[error, 'keyword'], ...language.tokenizer.functionbody],
      errorMessage: [
        // A `#{` in a string can close on a later line, as in `)}";`.
        [
          /^\s*\)*\}(?:(?:\\.|#\{[^{}]*\}|[^"{};@\\])*"|(?:\\.|#\{[^{}]*\}|[^'{};@\\])*')(?=\s*(?:[;+)}]|\/[/*]|$))/,
          'string'
        ],
        // The `;` is not written yet: only a line that can go on the message stays in it.
        [
          /^(?!\s*(?:[);]|\/\/|(?:\+\s*)?(?:["'(]|(?:[\w-]+\.)?\$(?![^\s"']*\s*:)|\w[\w.-]*\(|[\d.]+\s*$|$)))/,
          { token: '', next: '@pop' }
        ],
        // `#{}` in a string can hold quotes of its own. An unclosed quote ends with its line.
        [
          /~?(["'])(?:\\.|#\{(?:[^"'{}]|\{(?:[^"'{}]|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')*\}|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')*\}|(?!\1|#\{)[^\\])*(?:\1|(?:#\{.*|\\)?$)/,
          'string'
        ],
        [/url\((?=[^(]*\))/, { token: 'meta', next: '@urldeclaration' }],
        // No state of their own, so an unclosed `(` also ends with the message.
        ['@identifier\\(', 'meta'],
        [/[()]/, 'delimiter.parenthesis'],
        [/\{/, { token: 'delimiter.curly', switchTo: '@selectorbody' }],
        // Monaco looks for the unit of a number on the next line too.
        [/(?:\d*\.)?\d+(?:[eE][-+]?\d+)?$/, 'number'],
        { include: '@declarationbody' }
      ]
    }
  }
}

// Monaco's Less ends a value at the `//` or `;` of an unquoted URL, which hides the closing `)`.
function withUnquotedUrls(language: MonarchLanguage): MonarchLanguage {
  return {
    ...language,
    tokenizer: {
      ...language.tokenizer,
      attribute: [
        [/url\((?=.*\))(?=[^"')]*(?:\/\/|;))/, { token: 'tag', next: '@urldeclaration' }],
        ...language.tokenizer.attribute
      ]
    }
  }
}

export function registerStylesheetLanguages(monaco: {
  languages: Pick<typeof Monaco.languages, 'registerTokensProviderFactory'>
}): void {
  // A later factory replaces the one that Monaco's own contribution registered.
  monaco.languages.registerTokensProviderFactory('css', {
    create: async () => {
      const { language } = await import('monaco-editor/esm/vs/basic-languages/css/css.js')
      return withValuesOnNextLine(withRulesInBlocks(language), 'selectorbody', cssValue)
    }
  })
  monaco.languages.registerTokensProviderFactory('scss', {
    create: async () => {
      const { language } = await import('monaco-editor/esm/vs/basic-languages/scss/scss.js')
      return withValuesOnNextLine(withErrorMessages(language), 'selectorbody', cssValue)
    }
  })
  monaco.languages.registerTokensProviderFactory('less', {
    create: async () => {
      const { language } = await import('monaco-editor/esm/vs/basic-languages/less/less.js')
      return withValuesOnNextLine(withUnquotedUrls(language), 'root', [
        [/url\((?=\s*(?:[^\s"']|$))/, { token: 'tag', next: '@urldeclaration' }],
        { include: '@attribute' }
      ])
    }
  })
}
