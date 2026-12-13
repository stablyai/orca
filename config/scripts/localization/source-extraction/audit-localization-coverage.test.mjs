import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { collectLocalizationCandidates, findNewCandidates } from './audit-localization-coverage.mjs'

const root = process.cwd()
const scan = (file, source, options = {}) =>
  collectLocalizationCandidates(path.join(root, file), source, root, options).map(
    ({ kind, text }) => `${kind}: ${text}`
  )

describe('localization coverage audit', () => {
  it('flags catalog data the English catalog has no key for', () => {
    const source =
      "export const BOT_MCP_APPS = [{ id: 'x', name: 'X', line: 'Read the new things' }]"
    expect(scan('src/shared/bots/bot-mcp-apps.ts', source, { catalogEnglish: new Set() })).toEqual([
      'catalog-data:line: Read the new things'
    ])
    expect(
      scan('src/shared/bots/bot-mcp-apps.ts', source, {
        catalogEnglish: new Set(['Read the new things'])
      })
    ).toEqual([])
    const quoted = "export const BOT_MCP_APPS = [{ 'line': 'Read the new things' }]"
    expect(
      scan('src/shared/bots/bot-mcp-apps.ts', quoted, {
        catalogEnglish: new Set(['Read the new things'])
      })
    ).toEqual([])
  })

  it('passes the shipped app catalogs against the shipped English catalog', () => {
    const english = new Set()
    const walk = (node) =>
      typeof node === 'string' ? english.add(node) : Object.values(node).forEach(walk)
    walk(JSON.parse(readFileSync('src/renderer/src/i18n/locales/en.json', 'utf8')))
    for (const file of [
      'src/shared/bots/bot-mcp-apps.ts',
      'src/shared/composio/composio-curated-apps.ts'
    ]) {
      const hits = scan(file, readFileSync(file, 'utf8'), { catalogEnglish: english })
      expect(hits.filter((hit) => hit.startsWith('catalog-data:'))).toEqual([])
    }
  })

  it('flags a prose error message thrown in bots UI code, not codes or translated text', () => {
    const source = [
      "throw new Error('Reading more items failed')",
      "throw new Error(ok ? 'bot_avatar_invalid' : 'The upload went wrong')",
      "throw new Error('bot_avatar_type')",
      "throw new Error(translate('bots.x', 'Already translated text'))"
    ].join('\n')
    expect(scan('src/renderer/src/components/bots/x.ts', source)).toEqual([
      'error-message: Reading more items failed',
      'error-message: The upload went wrong'
    ])
    expect(scan('mobile/src/bots/x.ts', source)).toHaveLength(2)
    expect(scan('src/renderer/src/components/terminal/x.ts', source)).toEqual([])
  })

  it('lets a path-only allowlist entry cover a whole agent-facing file', () => {
    const reports = [
      {
        filePath: 'src/shared/bots/agent.ts',
        kind: 'object-property:message',
        text: 'A',
        dynamic: false
      },
      {
        filePath: 'src/shared/bots/ui.ts',
        kind: 'object-property:message',
        text: 'B',
        dynamic: false
      }
    ]
    expect(
      findNewCandidates(reports, [{ filePath: 'src/shared/bots/agent.ts', reason: 'agent text' }])
    ).toEqual([reports[1]])
  })

  it('flags raw string literals in array-valued JSX attributes and searchKeywords calls', () => {
    const source = [
      'export function Demo({ isMac, t }: { isMac: boolean; t: (k: string, f: string) => string }) {',
      '  return (',
      '    <SearchableSetting',
      '      className={["ignored-class"]}',
      '      keywords={[',
      "        'word wrap',",
      "        ...(isMac ? ['option key'] : ['alt key']),",
      "        ...(['as const keyword'] as const),",
      "        ...translateSearchKeyword('settings.demo.ok', 'ok'),",
      "        t('settings.demo.translated', 'translated')",
      '      ]}',
      '    />',
      '  )',
      '}'
    ].join('\n')
    expect(scan('src/renderer/src/components/settings/Demo.tsx', source)).toEqual([
      'jsx-attribute:keywords: word wrap',
      'jsx-attribute:keywords: option key',
      'jsx-attribute:keywords: alt key',
      'jsx-attribute:keywords: as const keyword'
    ])

    const searchKeywordsSource = [
      'export function Demo({ name, t }: { name: string; t: (k: string, f: string) => string }) {',
      '  return (',
      '    <SearchableSetting',
      '      keywords={searchKeywords([',
      '        name,',
      "        'raw keyword',",
      "        { key: 'settings.demo.ok', fallback: 'ok', aliases: ['ok-alias'] }",
      '      ], t)}',
      '    />',
      '  )',
      '}'
    ].join('\n')
    expect(scan('src/renderer/src/components/settings/Demo.tsx', searchKeywordsSource)).toEqual([
      'user-visible-call: raw keyword'
    ])

    const objectPropSearchKeywordsSource = [
      'export const ENTRY = {',
      "  cmdJKeywords: searchKeywords(['new raw keyword', { key: 'auto.x', fallback: 'ok' }]),",
      "  otherKeywords: searchKeywords([{ key: 'auto.y', fallback: 'ok' }])",
      '}'
    ].join('\n')
    expect(
      scan(
        'src/renderer/src/components/settings/general/general-search.ts',
        objectPropSearchKeywordsSource
      )
    ).toEqual(['user-visible-call: new raw keyword'])

    const conditionalSearchKeywordsSource = [
      'export function keywords(flags: Record<string, boolean>, isValid: (k: string) => boolean, removeAccount: () => void) {',
      "  const a = searchKeywords([flags['advanced'] ? 'power tools' : 'basic tools'])",
      "  const b = searchKeywords([isValid('beta') ? 'beta tools' : 'stable tools'])",
      "  const c = confirm('Delete this account?') ? removeAccount() : undefined",
      "  const d = confirm(flags['advanced']) ? removeAccount() : undefined",
      "  const e = searchKeywords([] satisfies ('type-only keyword')[])",
      "  const f = searchKeywords([] as ('type-only as')[])",
      "  const g = searchKeywords(['typed keyword'] satisfies readonly string[])",
      "  const h = searchKeywords(['const keyword'] as const)",
      '  return [a, b, c, d, e, f, g, h]',
      '}'
    ].join('\n')
    expect(
      scan(
        'src/renderer/src/components/settings/general/general-search.ts',
        conditionalSearchKeywordsSource
      )
    ).toEqual([
      'user-visible-call: power tools',
      'user-visible-call: basic tools',
      'user-visible-call: beta tools',
      'user-visible-call: stable tools',
      'user-visible-call: Delete this account?',
      'user-visible-call: typed keyword',
      'user-visible-call: const keyword'
    ])
  })

  it('enforces file+kind count-capped allowlist entries without covering other kinds', () => {
    const allowlist = [
      {
        filePath: 'src/renderer/src/components/settings/Demo.tsx',
        kind: 'jsx-attribute:keywords',
        count: 2
      }
    ]
    const atCap = [
      {
        filePath: 'src/renderer/src/components/settings/Demo.tsx',
        kind: 'jsx-attribute:keywords',
        text: 'first',
        dynamic: false
      },
      {
        filePath: 'src/renderer/src/components/settings/Demo.tsx',
        kind: 'jsx-attribute:keywords',
        text: 'second',
        dynamic: false
      }
    ]
    expect(findNewCandidates(atCap, allowlist)).toEqual([])

    const extraKeyword = {
      filePath: 'src/renderer/src/components/settings/Demo.tsx',
      kind: 'jsx-attribute:keywords',
      text: 'third',
      dynamic: false
    }
    const otherKind = {
      filePath: 'src/renderer/src/components/settings/Demo.tsx',
      kind: 'jsx-text',
      text: 'Visible heading',
      dynamic: false
    }
    expect(findNewCandidates([...atCap, extraKeyword, otherKind], allowlist)).toEqual([
      extraKeyword,
      otherKind
    ])
  })

  it('scans runtime class heritage expressions while skipping generic type arguments', () => {
    const source = [
      "class Screen extends makeBase({ title: 'Visible title' }) {}",
      "class GenericScreen extends makeBase({ subtitle: 'With type arg' })<'TypeOnly'> {}",
      "class TypedOnly extends Base<'TypeOnly'> {}",
      "const Dynamic = class extends makeBase<'IgnoredGeneric'>({ label: 'Dynamic label' }) {}"
    ].join('\n')
    expect(scan('src/renderer/src/components/settings/Screen.ts', source)).toEqual([
      'object-property:title: Visible title',
      'object-property:subtitle: With type arg',
      'object-property:label: Dynamic label'
    ])
  })

  it('stops ternary-condition and element-key suppression at function boundaries', () => {
    const source = [
      'export function evaluate(flags: Record<string, boolean>, check: (fn: () => unknown) => boolean, getKey: (fn: () => unknown) => string, keyOf: (value: unknown) => string, flag: string) {',
      "  const directCondition = { title: 'Direct condition title' } ? 'yes' : 'no'",
      "  const direct = flags['advanced'] ? { title: 'Branch title' } : null",
      "  const nestedTernary = check(() => ({ title: 'Callback title' })) ? 'yes' : 'no'",
      "  const comparedCallback = check(() => ({ title: 'Compared callback title' })) === true ? 'yes' : 'no'",
      "  const innerComparison = check(() => toast.error(flag === 'internal' ? 'Inner failure' : flag === 'suppressed')) === true ? 'yes' : 'no'",
      "  const nestedConfirm = (() => confirm('Proceed?'))() ? 'yes' : 'no'",
      "  const nestedElement = flags[getKey(() => ({ label: 'Element callback label' }))]",
      "  const computedMethod = flags[keyOf({ [keyOf({ title: 'Computed name title' })]() { return { label: 'Method body label' } } })]",
      "  const decoratedClass = flags[keyOf(class { @register({ title: 'Internal decorator title' }) method(@register({ title: 'Param decorator title' }) x = { title: 'Param default title' }) { return { label: 'Decorated method body' } } })]",
      "  const innerCondition = check(() => (flags['innerKey'] ? { title: 'Inner branch' } : null)) ? 'yes' : 'no'",
      '  return [directCondition, direct, nestedTernary, comparedCallback, innerComparison, nestedConfirm, nestedElement, computedMethod, decoratedClass, innerCondition]',
      '}'
    ].join('\n')
    expect(scan('src/renderer/src/components/settings/Evaluate.ts', source)).toEqual([
      'object-property:title: Branch title',
      'object-property:title: Callback title',
      'object-property:title: Compared callback title',
      'user-visible-call: Inner failure',
      'user-visible-call: Proceed?',
      'object-property:label: Element callback label',
      'object-property:label: Method body label',
      'object-property:title: Param default title',
      'object-property:label: Decorated method body',
      'object-property:title: Inner branch'
    ])
  })

  it('classifies nested user-visible calls and JSX expressions consistently', () => {
    const source = [
      'export function Notice() {',
      "  const entry = { customRender: <div>{showToast('Nested notice')}</div> }",
      '  return (',
      '    <div>',
      '      {entry.customRender}',
      "      {confirm('Delete this item?') ? 'Deleted' : 'Kept'}",
      "      {toast.error(<span data-id='ignored-attr'>{'Connection lost'}</span>)}",
      '    </div>',
      '  )',
      '}'
    ].join('\n')
    expect(scan('src/renderer/src/components/settings/Notice.tsx', source)).toEqual([
      'user-visible-call: Nested notice',
      'user-visible-call: Delete this item?',
      'jsx-expression: Deleted',
      'jsx-expression: Kept',
      'user-visible-call: Connection lost'
    ])
  })
})
