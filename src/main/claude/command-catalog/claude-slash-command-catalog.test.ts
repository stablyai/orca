import { describe, expect, it } from 'vitest'
import { ClaudeSlashCommandCatalog } from './claude-slash-command-catalog'
import {
  MAX_CLAUDE_COMMANDS,
  rewriteClaudeWireCommandText
} from './claude-slash-command-descriptors'
import { buildNativeChatPickerItems } from '../../../shared/native-chat/input/composer/native-chat-picker-items'
import { structuredSessionSlashCommands } from '../../../shared/agent-session/view/structured-agent-session-slash-menu'
import { nativeChatSessionSkills } from '../../../shared/native-chat/input/commands/native-chat-skill-visibility'

describe('ClaudeSlashCommandCatalog MCP prompts', () => {
  it('normalizes <server>:<prompt> (MCP) descriptors into picker commands and tracks their wire spelling', () => {
    const catalog = new ClaudeSlashCommandCatalog(undefined, {
      commands: [
        { name: 'help', description: 'Show help', builtin: true },
        {
          name: 'hc:check (MCP)',
          description: 'Run health check',
          argumentHint: '<target>'
        }
      ]
    })

    expect(catalog.commands).toEqual([
      {
        name: 'help',
        kind: 'command',
        kindUnspecified: true,
        description: 'Show help',
        builtin: true
      },
      {
        name: 'hc:check',
        kind: 'command',
        kindUnspecified: true,
        description: 'Run health check',
        argumentHint: '<target>'
      }
    ])
    expect(catalog.wireCommand('hc:check')).toBe('hc:check (MCP)')
    expect(catalog.wireCommand('help')).toBeUndefined()

    const items = buildNativeChatPickerItems(
      structuredSessionSlashCommands('claude', [], catalog.commands),
      [],
      'hc',
      '/',
      nativeChatSessionSkills('claude', catalog.commands)
    )
    expect(items).toContainEqual(
      expect.objectContaining({
        kind: 'command',
        name: 'hc:check',
        token: '/hc:check',
        description: 'Run health check',
        argumentHint: '<target>'
      })
    )
  })

  it('reconciles system/init mcp__<server>__<prompt> entries with descriptors and classifies late MCP prompts as commands', () => {
    const catalog = new ClaudeSlashCommandCatalog()

    // Descriptors arrive first (commands_changed when MCP connects before turn 1).
    expect(
      catalog.observe({
        type: 'system',
        subtype: 'commands_changed',
        commands: [
          { name: 'help', description: 'Show help', builtin: true },
          { name: 'my-srv:my-prompt (MCP)', description: 'Test prompt' }
        ]
      })
    ).toBe(true)

    // Turn 1 system/init lists the prompt under mcp__<server>__<prompt>.
    expect(
      catalog.observe({
        type: 'system',
        subtype: 'init',
        slash_commands: ['help', 'mcp__my-srv__my-prompt'],
        skills: []
      })
    ).toBe(true)
    expect(catalog.commands).toEqual([
      { name: 'help', kind: 'command', description: 'Show help', builtin: true },
      { name: 'my-srv:my-prompt', kind: 'command', description: 'Test prompt' }
    ])
    expect(catalog.wireCommand('my-srv:my-prompt')).toBe('my-srv:my-prompt (MCP)')

    // A second MCP server connects after system/init: stays a command, not a skill.
    expect(
      catalog.observe({
        type: 'system',
        subtype: 'commands_changed',
        commands: [
          { name: 'help', description: 'Show help', builtin: true },
          { name: 'my-srv:my-prompt (MCP)', description: 'Test prompt' },
          { name: 'hc:status (MCP)', description: 'Check status' }
        ]
      })
    ).toBe(true)
    expect(catalog.commands).toContainEqual({
      name: 'hc:status',
      kind: 'command',
      description: 'Check status'
    })
    expect(catalog.wireCommand('hc:status')).toBe('hc:status (MCP)')
  })

  it('respells unambiguous mcp__ init entries before descriptors arrive and upgrades ambiguous names on adoptInitialization', () => {
    const catalog = new ClaudeSlashCommandCatalog({
      type: 'system',
      subtype: 'init',
      slash_commands: ['help', 'mcp__hc__check', 'mcp__a__b__c'],
      skills: []
    })

    expect(catalog.commands).toEqual([
      { name: 'help', kind: 'command' },
      { name: 'hc:check', kind: 'command' },
      { name: 'mcp__a__b__c', kind: 'command' }
    ])
    expect(catalog.wireCommand('hc:check')).toBe('mcp__hc__check')
    expect(catalog.wireCommand('mcp__a__b__c')).toBeUndefined()

    catalog.adoptInitialization({
      commands: [
        { name: 'help', builtin: true },
        { name: 'hc:check (MCP)', description: 'Run health check' },
        { name: 'a__b:c (MCP)', description: 'Double underscore server' }
      ]
    })

    expect(catalog.commands).toEqual([
      { name: 'help', kind: 'command', builtin: true },
      { name: 'hc:check', kind: 'command', description: 'Run health check' },
      { name: 'a__b:c', kind: 'command', description: 'Double underscore server' }
    ])
    expect(catalog.wireCommand('hc:check')).toBe('hc:check (MCP)')
    expect(catalog.wireCommand('a__b:c')).toBe('a__b:c (MCP)')
  })

  it('keeps non-MCP namesakes on their direct wire spelling and clears removed MCP prompts', () => {
    const catalog = new ClaudeSlashCommandCatalog(undefined, {
      commands: [
        { name: 'hc:check', description: 'Plugin skill' },
        { name: 'hc:check (MCP)', description: 'MCP prompt' },
        { name: 'hc:only-mcp (MCP)', description: 'Only MCP' }
      ]
    })

    expect(catalog.wireCommand('hc:check')).toBeUndefined()
    expect(catalog.wireCommand('hc:only-mcp')).toBe('hc:only-mcp (MCP)')

    // Removing the MCP server drops its wire mapping.
    catalog.observe({
      type: 'system',
      subtype: 'commands_changed',
      commands: [{ name: 'hc:check', description: 'Plugin skill' }]
    })
    expect(catalog.wireCommand('hc:only-mcp')).toBeUndefined()
  })

  it('keeps metadata from the winning non-MCP descriptor regardless of arrival order', () => {
    const mcpFirst = new ClaudeSlashCommandCatalog(undefined, {
      commands: [
        { name: 'hc:check (MCP)', description: 'MCP prompt', argumentHint: '<mcp-target>' },
        { name: 'hc:check', description: 'Plugin skill' },
        { name: 'hc:bare (MCP)', description: 'MCP bare', argumentHint: '<mcp-bare>' },
        { name: 'hc:bare' }
      ]
    })

    expect(mcpFirst.commands).toEqual([
      { name: 'hc:check', kind: 'command', kindUnspecified: true, description: 'Plugin skill' },
      { name: 'hc:bare', kind: 'command', kindUnspecified: true }
    ])
    expect(mcpFirst.wireCommand('hc:check')).toBeUndefined()
    expect(mcpFirst.wireCommand('hc:bare')).toBeUndefined()

    const plainFirst = new ClaudeSlashCommandCatalog(undefined, {
      commands: [
        { name: 'hc:check', description: 'Plugin skill' },
        { name: 'hc:check (MCP)', description: 'MCP prompt', argumentHint: '<mcp-target>' }
      ]
    })

    expect(plainFirst.commands).toEqual([
      { name: 'hc:check', kind: 'command', kindUnspecified: true, description: 'Plugin skill' }
    ])
    expect(plainFirst.wireCommand('hc:check')).toBeUndefined()
  })

  it('keeps account-skill names distinct from MCP-only descriptors and reserves renamed bare names', () => {
    // Descriptors contain only the MCP prompt: account skill must not steal its bare name or wire mapping.
    const mcpOnly = new ClaudeSlashCommandCatalog(undefined, {
      commands: [{ name: 'hc:check (MCP)', description: 'MCP prompt' }]
    })
    mcpOnly.observe({
      type: 'system',
      subtype: 'init',
      slash_commands: ['anthropic-skills:hc:check', 'mcp__hc__check'],
      skills: ['anthropic-skills:hc:check']
    })

    expect(mcpOnly.commands).toEqual([
      { name: 'anthropic-skills:hc:check', kind: 'skill' },
      { name: 'hc:check', kind: 'command', description: 'MCP prompt' }
    ])
    expect(mcpOnly.wireCommand('anthropic-skills:hc:check')).toBeUndefined()
    expect(mcpOnly.wireCommand('hc:check')).toBe('hc:check (MCP)')

    // Descriptors list non-MCP `hc:check`: account skill reserves `hc:check` regardless of init order.
    for (const slash_commands of [
      ['anthropic-skills:hc:check', 'mcp__hc__check'],
      ['mcp__hc__check', 'anthropic-skills:hc:check']
    ]) {
      const nonMcp = new ClaudeSlashCommandCatalog(undefined, {
        commands: [{ name: 'hc:check', description: 'Account skill' }]
      })
      nonMcp.observe({
        type: 'system',
        subtype: 'init',
        slash_commands,
        skills: ['anthropic-skills:hc:check']
      })

      expect(nonMcp.commands?.filter((entry) => entry.name === 'hc:check')).toEqual([
        { name: 'hc:check', kind: 'skill', description: 'Account skill' }
      ])
      expect(nonMcp.commands?.map((entry) => entry.name).sort()).toEqual([
        'hc:check',
        'mcp__hc__check'
      ])
      expect(nonMcp.wireCommand('hc:check')).toBeUndefined()
      expect(nonMcp.wireCommand('mcp__hc__check')).toBeUndefined()
    }
  })

  it('preserves fallback wire mappings across adoptInitialization for retained rows omitted from the snapshot', () => {
    const catalog = new ClaudeSlashCommandCatalog({
      type: 'system',
      subtype: 'init',
      slash_commands: ['help', 'mcp__hc__check', 'mcp__a__b__c'],
      skills: []
    })

    catalog.adoptInitialization({
      commands: [
        { name: 'help', builtin: true },
        { name: 'a__b:c (MCP)', description: 'Double underscore server' }
      ]
    })

    expect(catalog.commands).toEqual([
      { name: 'help', kind: 'command', builtin: true },
      { name: 'hc:check', kind: 'command' },
      { name: 'a__b:c', kind: 'command', description: 'Double underscore server' }
    ])
    expect(catalog.wireCommand('hc:check')).toBe('mcp__hc__check')
    expect(catalog.mcpPromptAliases.get('hc:check')).toBe('mcp__hc__check')
    expect(catalog.wireCommand('a__b:c')).toBe('a__b:c (MCP)')

    // Authoritative commands_changed removing hc:check clears the retained fallback mapping.
    catalog.observe({
      type: 'system',
      subtype: 'commands_changed',
      commands: [{ name: 'help', builtin: true }]
    })
    expect(catalog.wireCommand('hc:check')).toBeUndefined()
    expect(catalog.mcpPromptAliases.has('hc:check')).toBe(false)
  })

  it('does not let a stale MCP descriptor override a non-MCP skill while keeping init-classified MCP prompt skills', () => {
    const staleForSkill = new ClaudeSlashCommandCatalog(undefined, {
      commands: [{ name: 'hc:check (MCP)', description: 'MCP prompt', argumentHint: '<target>' }]
    })
    staleForSkill.observe({
      type: 'system',
      subtype: 'init',
      slash_commands: ['hc:check'],
      skills: ['hc:check']
    })

    expect(staleForSkill.commands).toEqual([{ name: 'hc:check', kind: 'skill' }])
    expect(staleForSkill.wireCommand('hc:check')).toBeUndefined()
    expect(staleForSkill.mcpPromptAliases.has('hc:check')).toBe(false)

    // When init itself classifies the MCP prompt alias as a skill, keep its MCP wire mapping.
    const initSkillMcp = new ClaudeSlashCommandCatalog(undefined, {
      commands: [{ name: 'hc:check (MCP)', description: 'MCP prompt', argumentHint: '<target>' }]
    })
    initSkillMcp.observe({
      type: 'system',
      subtype: 'init',
      slash_commands: ['mcp__hc__check'],
      skills: ['mcp__hc__check']
    })

    expect(initSkillMcp.commands).toEqual([
      { name: 'hc:check', kind: 'skill', description: 'MCP prompt', argumentHint: '<target>' }
    ])
    expect(initSkillMcp.wireCommand('hc:check')).toBe('hc:check (MCP)')
    expect(initSkillMcp.mcpPromptAliases.get('hc:check')).toBe('mcp__hc__check')
  })

  it('removes fallback wire mappings superseded by non-MCP descriptors during adoptInitialization', () => {
    const catalog = new ClaudeSlashCommandCatalog({
      type: 'system',
      subtype: 'init',
      slash_commands: ['help', 'mcp__hc__check', 'mcp__hc__other'],
      skills: []
    })

    expect(catalog.wireCommand('hc:check')).toBe('mcp__hc__check')
    expect(catalog.wireCommand('hc:other')).toBe('mcp__hc__other')

    catalog.adoptInitialization({
      commands: [
        { name: 'help', builtin: true },
        { name: 'hc:check', description: 'Plain command' }
      ]
    })

    expect(catalog.commands).toEqual([
      { name: 'help', kind: 'command', builtin: true },
      { name: 'hc:check', kind: 'command', description: 'Plain command' },
      { name: 'hc:other', kind: 'command' }
    ])
    expect(catalog.wireCommand('hc:check')).toBeUndefined()
    expect(catalog.mcpPromptAliases.has('hc:check')).toBe(false)
    // Fallback mapping for retained rows omitted from the descriptor snapshot is preserved.
    expect(catalog.wireCommand('hc:other')).toBe('mcp__hc__other')
    expect(catalog.mcpPromptAliases.get('hc:other')).toBe('mcp__hc__other')
  })

  it('treats alias-only descriptor changes as catalog updates and keeps unchanged alias references stable', () => {
    const catalog = new ClaudeSlashCommandCatalog(undefined, {
      commands: [{ name: 'hc:check (MCP)', description: 'Health check', argumentHint: '<target>' }]
    })
    const initialAliases = catalog.mcpPromptAliases
    expect(initialAliases.get('hc:check')).toBe('mcp__hc__check')

    // Repeating an identical descriptor snapshot is a no-op and preserves the alias Map reference.
    expect(
      catalog.observe({
        type: 'system',
        subtype: 'commands_changed',
        commands: [
          { name: 'hc:check (MCP)', description: 'Health check', argumentHint: '<target>' }
        ]
      })
    ).toBe(false)
    expect(catalog.mcpPromptAliases).toBe(initialAliases)

    // Replacing the MCP descriptor with a plain descriptor having identical row fields must publish.
    expect(
      catalog.observe({
        type: 'system',
        subtype: 'commands_changed',
        commands: [{ name: 'hc:check', description: 'Health check', argumentHint: '<target>' }]
      })
    ).toBe(true)
    expect(catalog.wireCommand('hc:check')).toBeUndefined()
    expect(catalog.mcpPromptAliases.has('hc:check')).toBe(false)

    // Replacing the plain descriptor back with an identical-row MCP descriptor must also publish.
    expect(
      catalog.observe({
        type: 'system',
        subtype: 'commands_changed',
        commands: [
          { name: 'hc:check (MCP)', description: 'Health check', argumentHint: '<target>' }
        ]
      })
    ).toBe(true)
    expect(catalog.wireCommand('hc:check')).toBe('hc:check (MCP)')
    expect(catalog.mcpPromptAliases.get('hc:check')).toBe('mcp__hc__check')
  })

  it('preserves an ordinary command literally named mcp__<server>__<prompt> during system/init', () => {
    const catalog = new ClaudeSlashCommandCatalog(undefined, {
      commands: [
        { name: 'hc:check (MCP)', description: 'MCP prompt' },
        { name: 'mcp__hc__check', description: 'Ordinary command' }
      ]
    })

    catalog.observe({
      type: 'system',
      subtype: 'init',
      slash_commands: ['mcp__hc__check'],
      skills: []
    })

    expect(catalog.commands).toEqual([
      { name: 'mcp__hc__check', kind: 'command', description: 'Ordinary command' }
    ])
    expect(catalog.wireCommand('mcp__hc__check')).toBeUndefined()
    expect(catalog.mcpPromptAliases.size).toBe(0)
  })

  it('keeps the ordinary command row when adoptInitialization follows a fallback-renamed init row', () => {
    const catalog = new ClaudeSlashCommandCatalog({
      type: 'system',
      subtype: 'init',
      slash_commands: ['mcp__hc__check'],
      skills: []
    })

    expect(catalog.commands).toEqual([{ name: 'hc:check', kind: 'command' }])
    expect(catalog.wireCommand('hc:check')).toBe('mcp__hc__check')

    catalog.adoptInitialization({
      commands: [
        { name: 'hc:check (MCP)', description: 'MCP prompt' },
        { name: 'mcp__hc__check', description: 'Ordinary command' }
      ]
    })

    expect(catalog.commands).toEqual([
      { name: 'mcp__hc__check', kind: 'command', description: 'Ordinary command' },
      { name: 'hc:check', kind: 'command', description: 'MCP prompt' }
    ])
    expect(catalog.wireCommand('hc:check')).toBe('hc:check (MCP)')
    expect(catalog.wireCommand('mcp__hc__check')).toBeUndefined()
    expect(catalog.mcpPromptAliases.get('hc:check')).toBe('mcp__hc__check')
    expect(catalog.mcpPromptAliases.has('mcp__hc__check')).toBe(false)

    // Subsequent commands_changed with identical descriptors preserves command kind without churn.
    expect(
      catalog.observe({
        type: 'system',
        subtype: 'commands_changed',
        commands: [
          { name: 'mcp__hc__check', description: 'Ordinary command' },
          { name: 'hc:check (MCP)', description: 'MCP prompt' }
        ]
      })
    ).toBe(false)
    expect(catalog.commands).toEqual([
      { name: 'mcp__hc__check', kind: 'command', description: 'Ordinary command' },
      { name: 'hc:check', kind: 'command', description: 'MCP prompt' }
    ])

    // When only the plain mcp__ command exists (no MCP prompt), adoption reverts the fallback rename.
    const plainOnly = new ClaudeSlashCommandCatalog({
      type: 'system',
      subtype: 'init',
      slash_commands: ['help', 'mcp__hc__check'],
      skills: []
    })
    plainOnly.adoptInitialization({
      commands: [
        { name: 'help', builtin: true },
        { name: 'mcp__hc__check', description: 'Ordinary command' }
      ]
    })
    expect(plainOnly.commands).toEqual([
      { name: 'help', kind: 'command', builtin: true },
      { name: 'mcp__hc__check', kind: 'command', description: 'Ordinary command' }
    ])
    expect(plainOnly.wireCommand('hc:check')).toBeUndefined()
    expect(plainOnly.wireCommand('mcp__hc__check')).toBeUndefined()
    expect(plainOnly.mcpPromptAliases.size).toBe(0)

    // When init carries an ambiguous mcp__ name alongside both descriptors, adoption keeps both rows.
    const ambiguous = new ClaudeSlashCommandCatalog({
      type: 'system',
      subtype: 'init',
      slash_commands: ['mcp__a__b__c'],
      skills: []
    })
    ambiguous.adoptInitialization({
      commands: [
        { name: 'a__b:c (MCP)', description: 'MCP prompt' },
        { name: 'mcp__a__b__c', description: 'Ordinary command' }
      ]
    })
    expect(ambiguous.commands).toEqual([
      { name: 'mcp__a__b__c', kind: 'command', description: 'Ordinary command' },
      { name: 'a__b:c', kind: 'command', description: 'MCP prompt' }
    ])
    expect(ambiguous.wireCommand('a__b:c')).toBe('a__b:c (MCP)')
    expect(ambiguous.wireCommand('mcp__a__b__c')).toBeUndefined()
  })

  it('does not re-add prompts or commands omitted by a newer name-only catalog on adoptInitialization', () => {
    const catalog = new ClaudeSlashCommandCatalog({
      type: 'system',
      subtype: 'init',
      slash_commands: ['help', 'mcp__hc__check'],
      skills: []
    })
    expect(catalog.wireCommand('hc:check')).toBe('mcp__hc__check')

    // A newer name-only commands_changed removes the MCP prompt before initialize is adopted.
    expect(
      catalog.observe({
        type: 'system',
        subtype: 'commands_changed',
        slash_commands: ['help'],
        skills: []
      })
    ).toBe(true)

    catalog.adoptInitialization({
      commands: [
        { name: 'help', description: 'Show help', builtin: true },
        { name: 'hc:check (MCP)', description: 'Removed MCP prompt' },
        { name: 'removed-cmd', description: 'Removed ordinary command' }
      ]
    })

    expect(catalog.commands).toEqual([
      { name: 'help', kind: 'command', description: 'Show help', builtin: true }
    ])
    expect(catalog.wireCommand('hc:check')).toBeUndefined()
    expect(catalog.mcpPromptAliases.size).toBe(0)

    // Reverting a fallback-renamed ordinary command does not pull in an omitted plain namesake.
    const plainNamesake = new ClaudeSlashCommandCatalog({
      type: 'system',
      subtype: 'init',
      slash_commands: ['mcp__hc__check'],
      skills: []
    })
    plainNamesake.adoptInitialization({
      commands: [
        { name: 'hc:check', description: 'Omitted plain command' },
        { name: 'mcp__hc__check', description: 'Ordinary command' }
      ]
    })
    expect(plainNamesake.commands).toEqual([
      { name: 'mcp__hc__check', kind: 'command', description: 'Ordinary command' }
    ])
    expect(plainNamesake.wireCommand('hc:check')).toBeUndefined()
    expect(plainNamesake.wireCommand('mcp__hc__check')).toBeUndefined()
  })

  it('preserves existing streamed rows at MAX_CLAUDE_COMMANDS during adoptInitialization and appends colliding partners only when capacity permits', () => {
    const filler = (count: number) => Array.from({ length: count }, (_, i) => `c${i}`)

    // 1,024 init rows with a collision at the start: stays capped at 1,024 without displacing the tail row.
    const full = new ClaudeSlashCommandCatalog({
      type: 'system',
      subtype: 'init',
      slash_commands: ['mcp__hc__check', ...filler(MAX_CLAUDE_COMMANDS - 2), 'tail-cmd'],
      skills: []
    })
    full.adoptInitialization({
      commands: [
        { name: 'hc:check (MCP)', description: 'MCP prompt' },
        { name: 'mcp__hc__check', description: 'Ordinary command' },
        { name: 'tail-cmd', description: 'Tail command' }
      ]
    })
    expect(full.commands).toHaveLength(MAX_CLAUDE_COMMANDS)
    expect(full.commands?.[0]).toEqual({
      name: 'mcp__hc__check',
      kind: 'command',
      description: 'Ordinary command'
    })
    expect(full.commands?.at(-1)).toEqual({
      name: 'tail-cmd',
      kind: 'command',
      description: 'Tail command'
    })
    expect(full.wireCommand('hc:check')).toBeUndefined()
    expect(full.wireCommand('mcp__hc__check')).toBeUndefined()
    expect(full.mcpPromptAliases.has('hc:check')).toBe(false)

    // Ambiguous collision at the start of a full catalog also preserves the admitted tail row.
    const fullAmbiguous = new ClaudeSlashCommandCatalog({
      type: 'system',
      subtype: 'init',
      slash_commands: ['mcp__a__b__c', ...filler(MAX_CLAUDE_COMMANDS - 2), 'tail-cmd'],
      skills: []
    })
    fullAmbiguous.adoptInitialization({
      commands: [
        { name: 'a__b:c (MCP)', description: 'MCP prompt' },
        { name: 'mcp__a__b__c', description: 'Ordinary command' },
        { name: 'tail-cmd', description: 'Tail command' }
      ]
    })
    expect(fullAmbiguous.commands).toHaveLength(MAX_CLAUDE_COMMANDS)
    expect(fullAmbiguous.commands?.[0]).toEqual({
      name: 'mcp__a__b__c',
      kind: 'command',
      description: 'Ordinary command'
    })
    expect(fullAmbiguous.commands?.at(-1)).toEqual({
      name: 'tail-cmd',
      kind: 'command',
      description: 'Tail command'
    })
    expect(fullAmbiguous.wireCommand('a__b:c')).toBeUndefined()

    // 1,023 init rows with a collision at the start: expands to 1,024, keeping all existing rows ahead of the appended partner.
    const withRoom = new ClaudeSlashCommandCatalog({
      type: 'system',
      subtype: 'init',
      slash_commands: ['mcp__hc__check', ...filler(MAX_CLAUDE_COMMANDS - 3), 'tail-cmd'],
      skills: []
    })
    withRoom.adoptInitialization({
      commands: [
        { name: 'hc:check (MCP)', description: 'MCP prompt' },
        { name: 'mcp__hc__check', description: 'Ordinary command' },
        { name: 'tail-cmd', description: 'Tail command' }
      ]
    })
    expect(withRoom.commands).toHaveLength(MAX_CLAUDE_COMMANDS)
    expect(withRoom.commands?.[0]).toEqual({
      name: 'mcp__hc__check',
      kind: 'command',
      description: 'Ordinary command'
    })
    expect(withRoom.commands?.slice(-2)).toEqual([
      { name: 'tail-cmd', kind: 'command', description: 'Tail command' },
      { name: 'hc:check', kind: 'command', description: 'MCP prompt' }
    ])
    expect(withRoom.wireCommand('hc:check')).toBe('hc:check (MCP)')
    expect(withRoom.wireCommand('mcp__hc__check')).toBeUndefined()
    expect(withRoom.mcpPromptAliases.get('hc:check')).toBe('mcp__hc__check')
  })

  it('keeps skill descriptor aliases across stream init and adoptInitialization alongside MCP prompts', () => {
    const catalog = new ClaudeSlashCommandCatalog(undefined, {
      commands: [
        {
          name: 'ship-it',
          description: 'Ship the build',
          argumentHint: '<env>',
          aliases: ['deploy-prod']
        },
        { name: 'hc:check (MCP)', description: 'Run health check' }
      ]
    })
    catalog.observe({
      type: 'system',
      subtype: 'init',
      slash_commands: ['deploy-prod', 'mcp__hc__check'],
      skills: ['deploy-prod']
    })
    expect(catalog.commands).toEqual([
      { name: 'ship-it', kind: 'skill', description: 'Ship the build', argumentHint: '<env>' },
      { name: 'hc:check', kind: 'command', description: 'Run health check' }
    ])
    expect(catalog.wireCommand('ship-it')).toBeUndefined()
    expect(catalog.wireCommand('hc:check')).toBe('hc:check (MCP)')

    // Late adoptInitialization also applies skill aliases and reverts fallback renames owned by a skill alias.
    const late = new ClaudeSlashCommandCatalog({
      type: 'system',
      subtype: 'init',
      slash_commands: ['deploy-prod', 'mcp__hc__check'],
      skills: ['deploy-prod']
    })
    late.adoptInitialization({
      commands: [
        { name: 'ship-it', description: 'Ship the build', aliases: ['deploy-prod'] },
        { name: 'alias-owner', description: 'Skill with mcp__ alias', aliases: ['mcp__hc__check'] },
        { name: 'hc:check (MCP)', description: 'MCP prompt' }
      ]
    })
    expect(late.commands).toEqual([
      { name: 'ship-it', kind: 'skill', description: 'Ship the build' },
      { name: 'alias-owner', kind: 'command', description: 'Skill with mcp__ alias' },
      { name: 'hc:check', kind: 'command', description: 'MCP prompt' }
    ])
    expect(late.wireCommand('alias-owner')).toBeUndefined()
    expect(late.wireCommand('hc:check')).toBe('hc:check (MCP)')
    expect(late.mcpPromptAliases.get('hc:check')).toBe('mcp__hc__check')
  })

  it('enforces the serialized byte limit past 512 rows without displacing earlier rows on adoptInitialization', () => {
    const longDesc = 'é'.repeat(200)
    const longHint = 'é'.repeat(100)
    const longName = (i: number) => `${'x'.repeat(180)}-${String(i).padStart(4, '0')}`
    const fillers = Array.from({ length: 700 }, (_, i) => longName(i))
    const catalog = new ClaudeSlashCommandCatalog({
      type: 'system',
      subtype: 'init',
      slash_commands: ['mcp__hc__check', ...fillers],
      skills: []
    })
    catalog.adoptInitialization({
      commands: [
        { name: 'hc:check (MCP)', description: longDesc, argumentHint: longHint },
        { name: 'mcp__hc__check', description: longDesc, argumentHint: longHint },
        ...fillers.map((name) => ({ name, description: longDesc, argumentHint: longHint }))
      ]
    })
    const rows = catalog.commands ?? []
    expect(rows.length).toBeGreaterThan(512)
    expect(rows.length).toBeLessThan(fillers.length + 1)
    expect(Buffer.byteLength(JSON.stringify(rows), 'utf8')).toBeLessThanOrEqual(512 * 1024)
    expect(rows[0]).toEqual({
      name: 'mcp__hc__check',
      kind: 'command',
      description: longDesc,
      argumentHint: longHint
    })
    expect(rows.some((row) => row.name === 'hc:check')).toBe(false)
    expect(catalog.wireCommand('hc:check')).toBeUndefined()
    expect(catalog.mcpPromptAliases.has('hc:check')).toBe(false)
  })

  it('preserves exact (MCP) wire names for listed promptServers in at-rest probes', () => {
    const catalog = new ClaudeSlashCommandCatalog(
      undefined,
      {
        commands: [
          { name: 'help', builtin: true },
          { name: 'team:greet (MCP)', description: 'Greet user' },
          { name: 'other:greet (MCP)', description: 'Unlisted server' }
        ]
      },
      new Set(['team'])
    )
    expect(catalog.commands).toEqual([
      { name: 'help', kind: 'command', kindUnspecified: true, builtin: true },
      {
        name: 'team:greet (MCP)',
        kind: 'command',
        kindUnspecified: true,
        description: 'Greet user'
      }
    ])
    expect(catalog.wireCommand('team:greet (MCP)')).toBeUndefined()
  })
})

describe('rewriteClaudeWireCommandText', () => {
  const resolveDescriptor = (name: string) => (name === 'hc:check' ? 'hc:check (MCP)' : undefined)
  const resolveInitFallback = (name: string) => (name === 'hc:check' ? 'mcp__hc__check' : undefined)

  it('rewrites normalized MCP prompt invocations while preserving both valid wire spellings', () => {
    expect(rewriteClaudeWireCommandText('/hc:check', resolveDescriptor)).toBe('/hc:check (MCP)')
    expect(rewriteClaudeWireCommandText('/hc:check prod', resolveDescriptor)).toBe(
      '/hc:check (MCP) prod'
    )
    expect(rewriteClaudeWireCommandText('/hc:check\nmore context', resolveDescriptor)).toBe(
      '/hc:check (MCP)\nmore context'
    )
    expect(rewriteClaudeWireCommandText('/hc:check (MCP)', resolveDescriptor)).toBe(
      '/hc:check (MCP)'
    )
    expect(rewriteClaudeWireCommandText('/hc:check (MCP) prod', resolveDescriptor)).toBe(
      '/hc:check (MCP) prod'
    )
    expect(rewriteClaudeWireCommandText('/mcp__hc__check prod', resolveDescriptor)).toBe(
      '/mcp__hc__check prod'
    )
    expect(rewriteClaudeWireCommandText('/hc:check prod', resolveInitFallback)).toBe(
      '/mcp__hc__check prod'
    )
    expect(rewriteClaudeWireCommandText('/hc:check (MCP)', resolveInitFallback)).toBe(
      '/hc:check (MCP)'
    )
    expect(rewriteClaudeWireCommandText('/hc:check (MCP) prod', resolveInitFallback)).toBe(
      '/hc:check (MCP) prod'
    )
    expect(rewriteClaudeWireCommandText('/hc:check (MCP)\nmore', resolveInitFallback)).toBe(
      '/hc:check (MCP)\nmore'
    )
    expect(rewriteClaudeWireCommandText('/mcp__hc__check prod', resolveInitFallback)).toBe(
      '/mcp__hc__check prod'
    )
    expect(rewriteClaudeWireCommandText(' /hc:check', resolveDescriptor)).toBe(' /hc:check')
    expect(rewriteClaudeWireCommandText('/help', resolveDescriptor)).toBe('/help')
  })
})
