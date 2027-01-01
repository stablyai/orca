import type * as Monaco from 'monaco-editor'

const TOML_LANGUAGE_ID = 'toml'

const tomlLanguageConfiguration: Monaco.languages.LanguageConfiguration = {
  comments: { lineComment: '#' },
  brackets: [
    ['{', '}'],
    ['[', ']'],
    ['(', ')']
  ],
  autoClosingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '(', close: ')' },
    { open: '"', close: '"' },
    { open: "'", close: "'" }
  ]
}

const tomlMonarchLanguage: Monaco.languages.IMonarchLanguage = {
  defaultToken: '',
  tokenPostfix: '.toml',

  quoted: /"(?:[^"\\]|\\.)*"|'[^']*'/,
  // Dates may have a space before the time.
  number: /[+-]?\d[\w.:+-]*(?: \d\d:[\w.:+-]*)?/,
  tokenizer: {
    root: [
      // A comma outside quotes means a row of an array, not a table name.
      [/^\s*\[(?=(?:[^"'#,]|@quoted)*\][^"'#,\]]*(?:#|$))/, 'metatag', '@tableName'],
      // A code excerpt can start in the middle of an array.
      [/^\s*@number(?=\s*(?:[,\]#]|$))/, 'number'],
      [/([,[]\s*)(@number)(?=\s*(?:[,\]#]|$))/, ['delimiter', 'number']],
      // Monaco does not pair brackets in tokens that are strings.
      [/@quoted(?=\s*[.=])/, 'key.string'],
      [/[^\s=.,"'#[\]{}]+/, 'key'],
      [/@quoted/, 'string'],
      // Without its closing quote, a key or element is text to the end of the line.
      [/"(?:[^"\\]|\\.)*\\?$|'[^']*$/, 'string'],
      [/=/, 'delimiter', '@value'],
      [/[.,]/, 'delimiter'],
      { include: '@whitespace' }
    ],

    whitespace: [
      [/\s+/, 'white'],
      [/#.*$/, 'comment']
    ],

    tableName: [
      [/[^"'#]+(?=#|$)/, 'metatag', '@pop'],
      [/[^"'#]+/, 'metatag'],
      [/@quoted/, 'metatag.string']
    ],

    // A value ends with its line, unless a bracket or a multi-line string is still open.
    value: [[/^/, '', '@pop'], [/(?=[,}])/, '', '@pop'], { include: '@literal' }],

    literal: [
      { include: '@whitespace' },
      [/"""/, 'string', '@multiLineString'],
      [/'''/, 'string', '@multiLineLiteral'],
      [/"/, 'string', '@string'],
      // Backslashes are plain text between single quotes.
      [/'[^']*'?/, 'string'],
      [/\[/, 'delimiter', '@array'],
      [/\{/, 'delimiter', '@inlineTable'],
      [/(?:true|false)\b/, 'keyword'],
      [/[+-]?(?:inf|nan)\b/, 'number'],
      [/@number/, 'number']
    ],

    array: [
      // An array line never starts with `key =` or a table name, so the bracket was left open.
      [
        /^(?!\s*(?:"""|'''))(?=(?:@quoted|[\w.-]|\s)+=(?!=)|\s*\[+\s*(?!(?:true|false|inf|nan)\b)[A-Za-z_])/,
        '',
        '@popall'
      ],
      [/\]/, 'delimiter', '@pop'],
      [/,/, 'delimiter'],
      { include: '@literal' }
    ],

    inlineTable: [[/^(?=\s*\[)/, '', '@popall'], [/\}/, 'delimiter', '@pop'], { include: '@root' }],

    string: [
      [/^/, '', '@pop'],
      [/[^"\\]+/, 'string'],
      [/\\./, 'string.escape'],
      [/"/, 'string', '@pop']
    ],

    // Up to two quotes may touch the closing three.
    multiLineString: [
      [/[^"\\]+/, 'string'],
      [/\\(?:.|$)/, 'string.escape'],
      [/"{3,5}/, 'string', '@pop'],
      [/"/, 'string']
    ],

    multiLineLiteral: [
      [/[^']+/, 'string'],
      [/'{3,5}/, 'string', '@pop'],
      [/'/, 'string']
    ]
  }
}

export function registerTomlLanguage(monaco: {
  languages: Pick<
    typeof Monaco.languages,
    'register' | 'registerTokensProviderFactory' | 'setLanguageConfiguration'
  >
}): void {
  monaco.languages.register({ id: TOML_LANGUAGE_ID, extensions: ['.toml'], aliases: ['TOML'] })
  monaco.languages.setLanguageConfiguration(TOML_LANGUAGE_ID, tomlLanguageConfiguration)
  monaco.languages.registerTokensProviderFactory(TOML_LANGUAGE_ID, {
    create: () => tomlMonarchLanguage
  })
}
