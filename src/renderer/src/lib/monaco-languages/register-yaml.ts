import type * as Monaco from 'monaco-editor'

type MonarchLanguage = Monaco.languages.IMonarchLanguage

// Monaco ends a block scalar at any change of indentation. It has to end at a line not deeper than its key,
// even when it is empty, so the state name keeps the indentation of the key.
function withBlockScalars(language: MonarchLanguage): MonarchLanguage {
  return {
    ...language,
    header: /[|>][\d+-]*(?:\s*$|\s+#)/,
    // The header alone, as in `!tag |`. Its key is on an earlier line or missing.
    onlyHeader: /(?:[&!]\S* +)*@header/,
    itemWithKey: /(-)( +)(?=\S)(?!@onlyHeader)/,
    tokenizer: {
      ...language.tokenizer,
      root: [
        [
          /^( *)@itemWithKey(?=.*@header)/,
          ['white', 'operators', { token: 'white', next: '@blockScalarParent.$1 $3' }]
        ],
        // One space less, so that content can start below the header.
        [/^( *) (?=@onlyHeader)/, 'white', '@blockScalarParent.$1'],
        [/^( +)(?=\S.*@header)/, 'white', '@blockScalarParent.$1'],
        ...language.tokenizer.root
      ],
      blockScalarParent: [
        [/^/, { token: '', next: '@pop' }],
        [/@itemWithKey/, ['operators', { token: 'white', switchTo: '@blockScalarParent.$S2 $2' }]],
        { include: '@root' }
      ],
      blockStyle: [[/[|>](?:\d[+-]?|[+-]\d?)?(?=\s*$|\s+#)/, 'operators', '@multiString.$S2']],
      multiString: [
        [/^($S2 +)[^ ].*$/, 'string', '@multiStringContinued.$1'],
        // A Helm or Jinja line before the content can have any indentation.
        [/^ *\{[{%#].*$/, 'string'],
        [/^ *\S.*$/, { token: '@rematch', next: '@popall' }],
        [/\s*#.*$/, 'comment'],
        [/\s+/, 'white']
      ],
      multiStringContinued: [
        [/^$S2.*$/, 'string'],
        [/^\s+$/, 'white'],
        [/^.+$/, { token: '@rematch', next: '@popall' }]
      ]
    }
  }
}

export function registerYamlLanguage(monaco: {
  languages: Pick<typeof Monaco.languages, 'registerTokensProviderFactory'>
}): void {
  // A later factory replaces the one Monaco's own YAML contribution registered.
  monaco.languages.registerTokensProviderFactory('yaml', {
    create: async () => {
      const { language } = await import('monaco-editor/esm/vs/basic-languages/yaml/yaml.js')
      return withBlockScalars(language)
    }
  })
}
