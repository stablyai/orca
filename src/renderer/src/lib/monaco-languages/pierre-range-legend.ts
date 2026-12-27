import { PIERRE_TOKEN_PREFIX } from '../editor/appearance/plugin-monaco-token-rules'
import { PIERRE_TOKEN_TO_SCOPE } from './markdown-monaco-theme-rules'
import { PLUGIN_SYNTAX_TOKEN_TYPES } from './plugin-syntax-token-legend'

const scopes = new Map(PIERRE_TOKEN_TO_SCOPE)
scopes.set('keyword.import', 'keyword.control.import')
scopes.set('tag.component.jsx', 'entity.name.tag.component')
scopes.set('property', 'variable.other.property')
scopes.set('variable', 'variable.other.readwrite')
scopes.set('boolean', 'constant.language.boolean')
scopes.set('type.builtin', 'support.type.primitive')

const specialScopes = new Map([
  ['export', 'keyword.control.export'],
  ['from', 'keyword.control.from'],
  ['as', 'keyword.control.as'],
  ['default', 'keyword.control.default'],
  ['satisfies', 'keyword.control.satisfies'],
  ['function', 'storage.type.function'],
  ['class', 'storage.type.class'],
  ['type', 'storage.type.type'],
  ['enum', 'storage.type.enum'],
  ['interface', 'storage.type.interface'],
  ['namespace', 'storage.type.namespace'],
  ['=>', 'storage.type.function.arrow']
])
for (const [group, words] of Object.entries({
  flow: ['return', 'break', 'continue', 'yield', 'await'],
  conditional: ['if', 'else'],
  loop: ['for', 'do', 'while'],
  switch: ['switch', 'case'],
  trycatch: ['try', 'catch', 'finally', 'throw']
})) {
  for (const word of words) {
    specialScopes.set(word, `keyword.control.${group}`)
  }
}

const allScopes = new Set([...scopes.values(), ...specialScopes.values()])
const pierreTypes = [...allScopes].flatMap((scope) =>
  ['ts', 'tsx', 'js', 'jsx', 'html'].map((ext) => `${PIERRE_TOKEN_PREFIX}${scope}.${ext}`)
)

export const SYNTAX_OVERLAY_TOKEN_TYPES = [...PLUGIN_SYNTAX_TOKEN_TYPES, ...pierreTypes]

export const PIERRE_SCOPES: ReadonlyMap<string, string> = scopes
export const PIERRE_KEYWORD_SCOPES: ReadonlyMap<string, string> = specialScopes
