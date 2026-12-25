import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readHtmlScripts } from './plugin-editor-html-scripts'
import { checkPluginEditorEntry } from './plugin-editor-static-check'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('readHtmlScripts', () => {
  it('ignores scripts and import maps inside HTML comments while keeping line numbers', () => {
    const html = [
      '<!doctype html>',
      '<!--',
      '  <script type="importmap">{ "imports": { "old": "./old.js" } }</script>',
      '  <script type="module" src="./removed.js"></script>',
      '  <script>syntax error (</script>',
      '-->',
      '<script type="module" src="./editor.js"></script>',
      '<script type="module">',
      '  console.log("ok")',
      '</script>'
    ].join('\n')

    const parsed = readHtmlScripts(html)
    expect(parsed.importMap).toEqual({})
    expect(parsed.srcs).toEqual([{ src: './editor.js', module: true, line: 7, column: 1 }])
    expect(parsed.inline).toEqual([
      { text: '\n  console.log("ok")\n', module: true, lineOffset: 7 }
    ])
  })

  it('does not let comment markers inside script bodies swallow later scripts', () => {
    const html = [
      '<script>const open = "<!--"</script>',
      '<script type="module" src="./editor.js"></script>'
    ].join('\n')

    const parsed = readHtmlScripts(html)
    expect(parsed.inline).toEqual([{ text: 'const open = "<!--"', module: false, lineOffset: 0 }])
    expect(parsed.srcs).toEqual([{ src: './editor.js', module: true, line: 2, column: 1 }])
  })

  it('ignores script tags inside style, textarea, title, and attribute values, but keeps scripts after self-closing SVG style', () => {
    const html = [
      '<title><script src="./in-title.js"></script></title>',
      '<style>/* <script src="./in-style.js"></script> */</style>',
      '<textarea><script src="./in-textarea.js"></script></textarea>',
      '<div data-example="<script src=&quot;./in-attr.js&quot;></script>"></div>',
      '<svg><style/></svg>',
      '<script-runner src="./custom-element.js"></script-runner>',
      '<script type="module" src="./editor.js"></script>'
    ].join('\n')

    const parsed = readHtmlScripts(html)
    expect(parsed.srcs).toEqual([{ src: './editor.js', module: true, line: 7, column: 1 }])
    expect(parsed.inline).toEqual([])
  })

  it('reads exact type and src attributes rather than data-* prefixes, quoted values, or truncated >', () => {
    const html = [
      '<script data-type="custom" type="module" data-src="./wrong.js" src="./editor.js"></script>',
      '<script data-src="./not-a-src.js" data-note="src=\'./also-wrong.js\'" type="module">console.log(1)</script>',
      '<script data-expr="a>b" type="module" src="./after-gt.js"></script>',
      '<script type="application/json">{"ignored":true}</script>'
    ].join('\n')

    const parsed = readHtmlScripts(html)
    expect(parsed.srcs).toEqual([
      { src: './editor.js', module: true, line: 1, column: 1 },
      { src: './after-gt.js', module: true, line: 3, column: 1 }
    ])
    expect(parsed.inline).toEqual([{ text: 'console.log(1)', module: true, lineOffset: 1 }])
  })
})

describe('checkPluginEditorEntry', () => {
  it('passes when commented-out scripts or data-src/data-type attributes appear in the editor HTML', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-plugin-editor-html-'))
    tempDirs.push(dir)
    writeFileSync(
      join(dir, 'editor.html'),
      [
        '<!doctype html>',
        '<!-- <script type="module" src="./deleted-legacy.js"></script> -->',
        '<script data-type="custom" type="module" data-src="./unused.js" src="./editor.js"></script>'
      ].join('\n'),
      'utf8'
    )
    writeFileSync(join(dir, 'editor.js'), 'export const ready = true\n', 'utf8')

    const result = await checkPluginEditorEntry(dir, 'editor.html')
    expect(result.issues).toEqual([])
    expect(result.files).toEqual(['editor.html', 'editor.js'])
  })
})
