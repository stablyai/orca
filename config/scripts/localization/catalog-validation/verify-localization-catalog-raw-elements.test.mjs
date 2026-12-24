import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  collectLocalizationKeyReferences,
  collectLocalizationReferences,
  main as verifyCatalog
} from './verify-localization-catalog.mjs'
import { LOCALIZATION_SURFACES } from './localization-surfaces.mjs'
import { main as verifyRuntimeCatalog } from './generate-runtime-required-english-catalog.mjs'
import { main as verifyCatalogs } from './verify-localization-catalogs.mjs'

const tempDirs = []

afterEach(async () => {
  vi.restoreAllMocks()
  while (tempDirs.length > 0) {
    await fs.rm(tempDirs.pop(), { recursive: true, force: true })
  }
})

function scanTsx(sourceText, filePath = '/repo/src/renderer/src/Sample.tsx') {
  const violations = []
  collectLocalizationKeyReferences(filePath, sourceText, '/repo', violations)
  return violations
}

describe('verify-localization-catalog raw-element translation guard', () => {
  it('flags direct, multiline, template, dynamic, optional-chained, aliased, and dangerouslySetInnerHTML translation calls', () => {
    const source = `
import { translate, translate as trImport } from '@/i18n/i18n'
import { useTranslate, useTranslate as useLocalTr } from '@/i18n/use-translate'
import { useTranslation } from 'react-i18next'

export function Bad({ dynamicKey, id, i18n }: { dynamicKey: string; id: string; i18n: any }) {
  const t = useTranslate()
  const trHook = useLocalTr()
  const { t: trDestructured } = useTranslation()
  return (
    <div>
      <style>{t('a.direct', '.a{}')}</style>
      <script>
        {translate(
          'a.multiline',
          'void 0'
        )}
      </script>
      <style>{\`.b { color: \${t('a.template', 'red')}; }\`}</style>
      <style>{t(dynamicKey)}</style>
      <script>{t(\`prefix.\${id}\`)}</script>
      <style>{i18n?.t('a.optMember', '.c{}')}</style>
      <style>{t?.('a.optCall', '.d{}')}</style>
      <style>{trImport('a.importAlias', '.e{}')}</style>
      <style>{trHook('a.hookAlias', '.f{}')}</style>
      <div dangerouslySetInnerHTML={{ __html: t('a.htmlDiv', '<span/>') }} />
      <style dangerouslySetInnerHTML={{ __html: i18n.t('a.htmlStyle', '.g{}') }} />
      <section dangerouslySetInnerHTML={{ __html: trDestructured('a.htmlAlias', '<b/>') }} />
    </div>
  )
}
`
    const violations = scanTsx(source)
    expect(violations.map((v) => v.context)).toEqual([
      '<style>',
      '<script>',
      '<style>',
      '<style>',
      '<script>',
      '<style>',
      '<style>',
      '<style>',
      '<style>',
      '<div dangerouslySetInnerHTML>',
      '<style dangerouslySetInnerHTML>',
      '<section dangerouslySetInnerHTML>'
    ])
    expect(violations.every((v) => v.filePath === 'src/renderer/src/Sample.tsx')).toBe(true)
    expect(violations.every((v) => v.line > 0 && v.column > 0)).toBe(true)
  })

  it('catches direct and import-aliased useMobileTranslation hooks and lexically-earlier closure sinks', () => {
    const mobileSource = `
import { useMobileTranslation, useMobileTranslation as useM } from '../i18n/use-mobile-translation'

export function MobileBad() {
  const trDirect = useMobileTranslation()
  const trAliased = useM()
  return (
    <div>
      <style>{trDirect('m.style', '.a{}')}</style>
      <script>{trAliased('m.script', 'void 0')}</script>
      <div dangerouslySetInnerHTML={{ __html: trDirect('m.html', '<span/>') }} />
      <section dangerouslySetInnerHTML={{ __html: trAliased('m.htmlAlias', '<b/>') }} />
    </div>
  )
}
`
    expect(scanTsx(mobileSource, '/repo/mobile/src/MobileBad.tsx').map((v) => v.context)).toEqual([
      '<style>',
      '<script>',
      '<div dangerouslySetInnerHTML>',
      '<section dangerouslySetInnerHTML>'
    ])

    const hoistedSource = `
export function HoistedBad() {
  const renderStyle = () => <style>{trLater('h.style', '.x{}')}</style>
  const trLater = useLateTranslate()
  return <div>{renderStyle()}</div>
}

import { useTranslate as useLateTranslate } from '@/i18n/use-translate'
`
    expect(scanTsx(hoistedSource).map((v) => v.context)).toEqual(['<style>'])
  })

  it('allows static raw-element styles, style attributes on HTML elements, and capitalized components', () => {
    const source = `
import { useTranslate } from '@/i18n/use-translate'

function Style({ children }: { children: string }) {
  return <span>{children}</span>
}

function CustomCard(_props: { dangerouslySetInnerHTML: { __html: string } }) {
  return null
}

export function Safe() {
  const t = useTranslate()
  return (
    <div style={{ color: 'red' }}>
      <style>{'.ok { opacity: 1; }'}</style>
      <span>{t('a.text', 'Hello')}</span>
      <Style>{t('a.componentChild', 'Styled text')}</Style>
      <CustomCard dangerouslySetInnerHTML={{ __html: t('a.componentProp', 'Markup') }} />
    </div>
  )
}
`
    expect(scanTsx(source)).toEqual([])
  })

  it('fails closed before writing en.json or en-runtime-required.json in --fix mode', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-raw-element-guard-'))
    tempDirs.push(root)

    const localesDir = path.join(root, 'src', 'renderer', 'src', 'i18n', 'locales')
    const i18nDir = path.join(root, 'src', 'renderer', 'src', 'i18n')
    const componentDir = path.join(root, 'src', 'renderer', 'src', 'components')
    for (const sourceRoot of LOCALIZATION_SURFACES.desktop.sourceRoots) {
      const full = path.join(root, sourceRoot)
      if (sourceRoot.endsWith('.ts') || sourceRoot.endsWith('.tsx')) {
        await fs.mkdir(path.dirname(full), { recursive: true })
        await fs.writeFile(full, '', 'utf8')
      } else {
        await fs.mkdir(full, { recursive: true })
      }
    }
    await fs.mkdir(localesDir, { recursive: true })
    await fs.mkdir(componentDir, { recursive: true })

    const initialEn = `${JSON.stringify({ existing: 'Existing' }, null, 2)}\n`
    const initialRuntime = `${JSON.stringify({}, null, 2)}\n`
    const enPath = path.join(localesDir, 'en.json')
    const runtimePath = path.join(i18nDir, 'en-runtime-required.json')
    await fs.writeFile(enPath, initialEn, 'utf8')
    await fs.writeFile(runtimePath, initialRuntime, 'utf8')
    await fs.writeFile(
      path.join(componentDir, 'Broken.tsx'),
      `export function Broken(t: (k: string, d: string) => string) {
  return (
    <div>
      <span>{t('new.missingKey', 'Added if fix ran')}</span>
      <style>{t('new.rawStyle', '.x { opacity: 0; }')}</style>
    </div>
  )
}
`,
      'utf8'
    )

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const surface = {
      localesDir: path.join('src', 'renderer', 'src', 'i18n', 'locales'),
      sourceRoots: [path.join('src', 'renderer', 'src')],
      runtimeRequiredPath: path.join('src', 'renderer', 'src', 'i18n', 'en-runtime-required.json'),
      sourceDefaultedKeys: [],
      fillsPluralForms: false,
      syncCatalogCommand: 'pnpm run sync:localization-catalog',
      syncRuntimeCatalogCommand: 'pnpm run sync:localization-runtime-catalog'
    }

    const catalogFixExit = await verifyCatalog(root, {
      fix: true,
      pluginCatalogs: [],
      surface
    })
    expect(catalogFixExit).toBe(1)
    expect(await fs.readFile(enPath, 'utf8')).toBe(initialEn)

    const runtimeFixExit = await verifyRuntimeCatalog(root, ['--fix'])
    expect(runtimeFixExit).toBe(1)
    expect(await fs.readFile(runtimePath, 'utf8')).toBe(initialRuntime)

    const sharedReferences = await collectLocalizationReferences(root, [
      path.join('src', 'renderer', 'src')
    ])
    expect(await verifyRuntimeCatalog(root, ['--fix'], sharedReferences)).toBe(1)
    expect(await fs.readFile(runtimePath, 'utf8')).toBe(initialRuntime)

    const catalogsExit = await verifyCatalogs(root)
    expect(catalogsExit).toBe(1)
    expect(errorSpy).toHaveBeenCalled()
  })
})
