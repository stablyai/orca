import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { findZhResidue, readableZhCopy } from './locale-zh-mechanical-residue.mjs'

const rules = (value) => findZhResidue(value).map((hit) => hit.rule)

describe('zh mechanical residue rules', () => {
  it('flags half-width punctuation directly after Chinese', () => {
    expect(rules('上次刷新: {{value0}}')).toEqual(['half-width-punctuation-after-cjk'])
    expect(rules('此工作区,如果该会话结束')).toEqual(['half-width-punctuation-after-cjk'])
  })

  it('leaves host:port and other Latin-adjacent colons alone', () => {
    expect(rules('wss://host/path')).toEqual([])
    expect(rules('IPv6 地址或 ws(s):// URL')).toEqual([])
  })

  it('flags straight quotes only around Chinese, not around a Latin identifier or command', () => {
    expect(rules('在终端中运行"gh auth login"以连接')).toEqual([])
    expect(rules('找不到有效的"scripts"或"issueCommand"定义')).toEqual([])
    expect(rules('不能是 "." / ".."')).toEqual([])
    expect(rules('请先"重新安装"再试')).toEqual(['straight-quotes-in-cjk'])
    expect(rules('打开 "https://example.com" 后继续')).toEqual([])
  })

  it('flags 您 so the catalog keeps one register', () => {
    expect(rules('您的 GitHub 账户无法合并到此仓库')).toEqual(['formal-second-person'])
    expect(rules('你的 GitHub 账户无法合并到此仓库')).toEqual([])
  })

  it('flags Taiwan-only renderings but not shared Simplified words', () => {
    expect(rules('正在将 {{count}} 个文件上传到远端…')).toEqual(['taiwan-only-term'])
    expect(rules('终端左右间距，单位为像素。')).toEqual([])
    expect(rules('托管浏览器标签页在服务器（串流）中不可用')).toEqual([])
  })

  it('ignores values without Chinese and strips placeholders, markup, URLs and code spans', () => {
    expect(findZhResidue('Working tree clean')).toEqual([])
    expect(findZhResidue('{{count}} × {{reason}}')).toEqual([])
    expect(
      readableZhCopy('参见 https://example.com/x，<b>这里</b> `code`').replace(/\s+/g, ' ').trim()
    ).toBe('参见 ，这里')
    expect(rules('运行 `<yaml>orca.yaml</yaml>`')).toEqual([])
  })

  it('strips only real tags, so a comparison stays visible and punctuation after a closing tag is still seen', () => {
    expect(rules('值 < 3 时请您选择 > 2')).toEqual(['formal-second-person'])
    expect(rules('<b>完成</b>:')).toEqual(['half-width-punctuation-after-cjk'])
  })

  it('strips code spans before URLs, so a URL in backticks cannot take the prose after it with it', () => {
    expect(rules('运行 `https://example.com`，请您检查 `foo`')).toEqual(['formal-second-person'])
  })

  it('reports every hit with the evidence a fix needs', () => {
    expect(findZhResidue('上次刷新: 请您')).toEqual([
      {
        rule: 'half-width-punctuation-after-cjk',
        evidence: '上次刷新:',
        message: expect.any(String)
      },
      { rule: 'formal-second-person', evidence: '您', message: expect.any(String) }
    ])
  })
})

describe('zh catalog quality ratchet', () => {
  function fixture(zh, en = { a: { hello: 'Hello', name: 'Name' } }) {
    const root = mkdtempSync(path.join(os.tmpdir(), 'zh-catalog-quality-'))
    const locales = path.join(root, 'src', 'renderer', 'src', 'i18n', 'locales')
    mkdirSync(locales, { recursive: true })
    writeFileSync(path.join(locales, 'en.json'), JSON.stringify(en, null, 2))
    writeFileSync(path.join(locales, 'zh.json'), JSON.stringify(zh, null, 2))
    return root
  }

  it('collects residue and policy drift as separate kinds and skips untranslated keys', async () => {
    // Kagi is in NEVER_TRANSLATE_VALUES, so a translated Kagi is policy drift; Name has no zh.
    const root = fixture(
      { a: { hello: '上次刷新: 你好', kagi: '卡吉' } },
      { a: { hello: 'Hello', kagi: 'Kagi', name: 'Name' } }
    )
    try {
      const { collectZhCatalogQualityEntries } =
        await import('../static-analysis/ratchets/source-budget/check-zh-catalog-quality-ratchet.mjs')
      expect(collectZhCatalogQualityEntries(root)).toEqual([
        'policy-drift:a.kagi',
        'residue:a.hello'
      ])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('fails values that only repairCatalog pins, and explains them with the pinned value', async () => {
    // Neither en value makes repairTranslatedValue rewrite the edited zh; only repairCatalog's
    // menu and native-picker pins do.
    const root = fixture(
      {
        menu: { gettingStarted: '开始使用', exploreOrca: '探索 Orca' },
        settings: { appearance: { language: { chinese: '简体中文' } } }
      },
      {
        menu: { gettingStarted: 'Getting Started with Orca', exploreOrca: 'Explore Orca' },
        settings: { appearance: { language: { chinese: '中文（简体）' } } }
      }
    )
    try {
      const { collectZhCatalogQualityEntries, explainZhCatalogQualityEntry } =
        await import('../static-analysis/ratchets/source-budget/check-zh-catalog-quality-ratchet.mjs')
      expect(collectZhCatalogQualityEntries(root)).toEqual([
        'policy-drift:menu.gettingStarted',
        'policy-drift:settings.appearance.language.chinese'
      ])
      expect(explainZhCatalogQualityEntry(root, 'policy-drift:menu.gettingStarted')).toContain(
        '"Orca 入门"'
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
