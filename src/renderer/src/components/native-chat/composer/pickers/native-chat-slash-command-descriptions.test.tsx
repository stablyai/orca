// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { setRendererUiLanguage, translate } from '@/i18n/i18n'
import { TranslationScopeProvider } from '@/i18n/translation-scope-provider'
import { TranslationScopeContext, type Translate } from '@/i18n/use-translate'
import { stripUnsafeDisplayCharacters } from '../../../../../../shared/text/display-text-safety'
import { sliceAtCodeUnitLimit } from '../../../../../../shared/text/surrogate-safe-text-slice'
import type { ComposerAutocomplete } from '../../../../../../shared/native-chat/input/composer/native-chat-composer-autocomplete'
import { MCP_SKILL_NOTICES } from '../../../../../../shared/native-chat/input/composer/native-chat-reported-skill'
import { NativeChatPickerMenu } from './NativeChatAutocompleteMenus'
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

type SlashAutocomplete = Extract<ComposerAutocomplete, { mode: 'slash' }>

const slashAutocomplete = (items: SlashAutocomplete['items']): SlashAutocomplete => ({
  mode: 'slash',
  query: '',
  triggerKey: '/:0',
  prefix: '/',
  dispatchable: true,
  grouped: false,
  commandsEnabled: true,
  skillsEnabled: true,
  skillStatus: 'ready',
  items
})

const pickerSanitize = (text: string): string =>
  sliceAtCodeUnitLimit(stripUnsafeDisplayCharacters(text), PICKER_DESCRIPTION_MAX_CODE_UNITS)

afterEach(async () => {
  cleanup()
  await setRendererUiLanguage('en')
})

describe('NativeChatPickerMenu reactive description localization', () => {
  const clearCommand = {
    kind: 'command' as const,
    id: 'command:clear',
    name: 'clear',
    token: '/clear',
    description: 'Clear the conversation',
    skillCollision: false
  }

  it('passes reactive t from TranslationScopeContext into PickerOption description lookups', () => {
    const autocomplete = slashAutocomplete([clearCommand])
    const makeScope = (prefix: string): { t: Translate; intlLocale: string } => ({
      t: (key, fallback, options) =>
        key === 'components.native-chat.slashCommandDescriptions.clearConversation'
          ? `${prefix}:${fallback}`
          : translate(key, fallback, options),
      intlLocale: 'en'
    })
    const scopeA = makeScope('lang-a')
    const scopeB = makeScope('lang-b')
    const menu = (
      <NativeChatPickerMenu
        autocomplete={autocomplete}
        activeIndex={0}
        listboxId="slash-menu-context"
        onChoose={() => {}}
        onRetry={() => {}}
      />
    )

    const { rerender } = render(
      <TranslationScopeContext.Provider value={scopeA}>{menu}</TranslationScopeContext.Provider>
    )
    expect(screen.getByText('lang-a:Clear the conversation')).toBeTruthy()

    rerender(
      <TranslationScopeContext.Provider value={scopeB}>{menu}</TranslationScopeContext.Provider>
    )
    expect(screen.getByText('lang-b:Clear the conversation')).toBeTruthy()
  })

  it('updates mounted command and skill rows reactively when UI language switches', async () => {
    await setRendererUiLanguage('en')
    const autocomplete = slashAutocomplete([
      clearCommand,
      {
        kind: 'command',
        id: 'command:new',
        name: 'new',
        token: '/new',
        description: 'Start a new chat',
        skillCollision: false
      },
      {
        kind: 'skill',
        id: 'skill:mcp-connecting',
        name: 'mcp-connecting',
        token: '/mcp-connecting',
        description: MCP_SKILL_NOTICES.connecting,
        unavailableReason: MCP_SKILL_NOTICES.connecting,
        sources: []
      },
      {
        kind: 'skill',
        id: 'skill:custom',
        name: 'custom',
        token: '/custom',
        description: 'Custom user skill description',
        sources: []
      }
    ])

    render(
      <TranslationScopeProvider>
        <NativeChatPickerMenu
          autocomplete={autocomplete}
          activeIndex={0}
          listboxId="slash-menu-locale"
          onChoose={() => {}}
          onRetry={() => {}}
        />
      </TranslationScopeProvider>
    )

    expect(screen.getByText('Clear the conversation')).toBeTruthy()
    expect(screen.getByText('Start a new chat')).toBeTruthy()
    expect(screen.getByText('Custom user skill description')).toBeTruthy()

    await act(async () => {
      await setRendererUiLanguage('zh')
    })

    expect(screen.getByText('清除对话')).toBeTruthy()
    expect(screen.getByText('开始新聊天')).toBeTruthy()
    expect(screen.queryByText(MCP_SKILL_NOTICES.connecting)).toBeNull()
    expect(screen.getByText('Custom user skill description')).toBeTruthy()
  })
})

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

describe('localizeBuiltinSkillDescription and safety guards', () => {
  const builtinTables: readonly SlashCommandDescriptionCopy[] = [
    {
      'orca-cli': {
        'Operate Orca worktrees and terminals': (t) =>
          t('test.builtinSkill.orcaCli', 'Localized Orca CLI')
      },
      clear: {
        'Clear the conversation': () => 'Built-in skill clear should not shadow command'
      }
    }
  ]

  it('normalizes optional skill: prefix and falls back from command rows without shadowing commands', () => {
    const mockT: Translate = (_key, fallback) => `[zh] ${fallback}`
    const desc = 'Operate Orca worktrees and terminals'

    expect(localizeBuiltinSkillDescription('skill:orca-cli', desc, mockT, builtinTables)).toBe(
      '[zh] Localized Orca CLI'
    )
    expect(localizeBuiltinSkillDescription('orca-cli', desc, mockT, builtinTables)).toBe(
      '[zh] Localized Orca CLI'
    )
    expect(localizeSlashCommandDescription('orca-cli', desc, mockT, builtinTables)).toBe(
      '[zh] Localized Orca CLI'
    )
    expect(localizeSlashCommandDescription('skill:orca-cli', desc, mockT, builtinTables)).toBe(
      '[zh] Localized Orca CLI'
    )
    expect(
      localizeSlashCommandDescription('clear', 'Clear the conversation', mockT, builtinTables)
    ).toBe('[zh] Clear the conversation')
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
