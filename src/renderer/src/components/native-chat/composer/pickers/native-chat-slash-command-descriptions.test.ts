import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Translate } from '@/i18n/use-translate'
import { stripUnsafeDisplayCharacters } from '../../../../../../shared/text/display-text-safety'
import { sliceAtCodeUnitLimit } from '../../../../../../shared/text/surrogate-safe-text-slice'
import {
  BUNDLED_SKILL_ENTRIES,
  LIVE_SLASH_COMMAND_ENTRIES,
  type DescriptionCatalogEntry
} from './native-chat-description-catalog'
import {
  BUILTIN_SKILL_DESCRIPTION_TABLES,
  PICKER_DESCRIPTION_MAX_CODE_UNITS,
  SLASH_COMMAND_DESCRIPTION_TABLES,
  findTruncatedDescriptionCollisions,
  localizeBuiltinSkillDescription,
  localizeSlashCommandDescription,
  lookupLocalizedDescription,
  type SlashCommandDescriptionCopy
} from './native-chat-slash-command-descriptions'

const pickerSanitize = (text: string): string =>
  sliceAtCodeUnitLimit(stripUnsafeDisplayCharacters(text), PICKER_DESCRIPTION_MAX_CODE_UNITS)

describe('240-code-unit truncation lookup and collision safety', () => {
  it('recovers localized copy after 240-code-unit sanitization including 239-unit surrogate boundary', () => {
    const longAscii = `${'A'.repeat(235)} description extending past the 240 code unit limit.`
    const longSurrogate = `${'B'.repeat(239)}🚀 trailing text past the limit`
    const withUnsafe = `Prefix\u200b ${'C'.repeat(240)} suffix`
    const tables: readonly SlashCommandDescriptionCopy[] = [
      {
        context: {
          [longAscii]: () => '已本地化长描述',
          [longSurrogate]: () => '代理对边界本地化',
          [withUnsafe]: () => '清理控制字符后本地化'
        }
      }
    ]

    expect(pickerSanitize(longAscii)).toHaveLength(240)
    expect(pickerSanitize(longSurrogate)).toHaveLength(239)
    expect(lookupLocalizedDescription('context', longAscii, tables)).toBe('已本地化长描述')
    expect(lookupLocalizedDescription('context', pickerSanitize(longAscii), tables)).toBe(
      '已本地化长描述'
    )
    expect(lookupLocalizedDescription('context', pickerSanitize(longSurrogate), tables)).toBe(
      '代理对边界本地化'
    )
    expect(lookupLocalizedDescription('context', pickerSanitize(withUnsafe), tables)).toBe(
      '清理控制字符后本地化'
    )
    expect(findTruncatedDescriptionCollisions(tables)).toEqual([])
  })

  it('detects post-truncation collisions and refuses to guess on ambiguous truncated text', () => {
    const sharedPrefix = 'S'.repeat(240)
    const first = `${sharedPrefix} variant one`
    const second = `${sharedPrefix} variant two`
    const tables: readonly SlashCommandDescriptionCopy[] = [
      {
        ambiguous: {
          [first]: () => 'First translation',
          [second]: () => 'Second translation'
        }
      }
    ]

    expect(findTruncatedDescriptionCollisions(tables)).toEqual([
      { name: 'ambiguous', truncated: sharedPrefix, first, second }
    ])
    expect(lookupLocalizedDescription('ambiguous', first, tables)).toBe('First translation')
    expect(lookupLocalizedDescription('ambiguous', second, tables)).toBe('Second translation')
    expect(lookupLocalizedDescription('ambiguous', sharedPrefix, tables)).toBeUndefined()
  })

  it('has no post-truncation collisions across all registered description tables', () => {
    expect(
      findTruncatedDescriptionCollisions([
        ...SLASH_COMMAND_DESCRIPTION_TABLES,
        ...BUILTIN_SKILL_DESCRIPTION_TABLES
      ])
    ).toEqual([])
  })
})

// Why: these keys are source-defaulted, so en.json must hold exactly the English the source passes.
describe('source-defaulted description catalog', () => {
  const nativeChat = JSON.parse(
    readFileSync(join(process.cwd(), 'src/renderer/src/i18n/locales/en.json'), 'utf8')
  ).components['native-chat']
  const catalogWords = (entries: readonly DescriptionCatalogEntry[]): Record<string, string> =>
    Object.fromEntries(entries.map(([, keySuffix, english]) => [keySuffix, english]))

  it('en.json holds exactly the registered English', () => {
    const liveKeys = Object.entries(nativeChat.slashCommandDescriptions).filter(([key]) =>
      /^(?:omp|opencode)[A-Z]/.test(key)
    )
    expect(Object.fromEntries(liveKeys)).toEqual(catalogWords(LIVE_SLASH_COMMAND_ENTRIES))
    expect(LIVE_SLASH_COMMAND_ENTRIES).toHaveLength(liveKeys.length)
    expect(nativeChat.builtinSkillDescriptions).toEqual(catalogWords(BUNDLED_SKILL_ENTRIES))
    expect(BUNDLED_SKILL_ENTRIES).toHaveLength(
      Object.keys(nativeChat.builtinSkillDescriptions).length
    )
  })

  it('resolves every registered entry, including after 240-code-unit sanitization', () => {
    const keyOf: Translate = (key) => key
    for (const [name, keySuffix, english] of LIVE_SLASH_COMMAND_ENTRIES) {
      const key = `components.native-chat.slashCommandDescriptions.${keySuffix}`
      expect(localizeSlashCommandDescription(name, english, keyOf)).toBe(key)
      expect(localizeSlashCommandDescription(name, pickerSanitize(english), keyOf)).toBe(key)
    }
    for (const [name, keySuffix, english] of BUNDLED_SKILL_ENTRIES) {
      const key = `components.native-chat.builtinSkillDescriptions.${keySuffix}`
      expect(localizeBuiltinSkillDescription(name, pickerSanitize(english), keyOf)).toBe(key)
      expect(localizeSlashCommandDescription(`skill:${name}`, english, keyOf)).toBe(key)
    }
  })
})

describe('localizeBuiltinSkillDescription and safety guards', () => {
  const builtinTables: readonly SlashCommandDescriptionCopy[] = [
    {
      'orca-cli': {
        'Operate Quibo worktrees and terminals': (t) =>
          t('test.builtinSkill.orcaCli', 'Localized Quibo CLI')
      },
      clear: {
        'Clear the conversation': () => 'Built-in skill clear should not shadow command'
      }
    }
  ]

  it('normalizes optional skill: prefix and falls back from command rows without shadowing commands', () => {
    const mockT: Translate = (_key, fallback) => `[zh] ${fallback}`
    const desc = 'Operate Quibo worktrees and terminals'

    expect(localizeBuiltinSkillDescription('skill:orca-cli', desc, mockT, builtinTables)).toBe(
      '[zh] Localized Quibo CLI'
    )
    expect(localizeBuiltinSkillDescription('orca-cli', desc, mockT, builtinTables)).toBe(
      '[zh] Localized Quibo CLI'
    )
    expect(localizeSlashCommandDescription('orca-cli', desc, mockT, builtinTables)).toBe(
      '[zh] Localized Quibo CLI'
    )
    expect(localizeSlashCommandDescription('skill:orca-cli', desc, mockT, builtinTables)).toBe(
      '[zh] Localized Quibo CLI'
    )
    expect(
      localizeSlashCommandDescription('clear', 'Clear the conversation', mockT, builtinTables)
    ).toBe('[zh] Clear the conversation')
  })

  it('passes the reactive t to built-in Antigravity command descriptions', () => {
    const mockT: Translate = (_key, fallback) => `[zh] ${fallback}`

    expect(
      localizeSlashCommandDescription('plan', 'Plan carefully before executing a task.', mockT)
    ).toBe('[zh] Plan carefully before executing a task.')
  })

  it('guards prototype keys and passes through unknown or empty descriptions safely', () => {
    expect(localizeSlashCommandDescription('__proto__', 'toString')).toBe('toString')
    expect(localizeSlashCommandDescription('constructor', 'valueOf')).toBe('valueOf')
    expect(localizeBuiltinSkillDescription('__proto__', 'hasOwnProperty')).toBe('hasOwnProperty')
    expect(localizeBuiltinSkillDescription('skill:constructor', 'toString')).toBe('toString')
    expect(localizeSlashCommandDescription('clear', 'Unregistered description')).toBe(
      'Unregistered description'
    )
    expect(localizeBuiltinSkillDescription('custom', 'Custom skill text')).toBe('Custom skill text')
    expect(localizeBuiltinSkillDescription('custom', null)).toBeNull()
    expect(localizeBuiltinSkillDescription('custom', undefined)).toBeUndefined()
    expect(localizeSlashCommandDescription('clear', undefined)).toBeUndefined()
    expect(localizeSlashCommandDescription('clear', '')).toBe('')
  })
})
