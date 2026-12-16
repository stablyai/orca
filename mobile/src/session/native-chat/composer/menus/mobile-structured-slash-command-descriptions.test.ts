import { describe, expect, it } from 'vitest'
import type { DiscoveredSkill } from '../../../../../../src/shared/skills/discovery/skills'
import type { Translate } from '../../../../i18n/mobile-i18n'
import {
  mobileComposerCatalog,
  mobileComposerSkillTokens
} from './mobile-native-chat-composer-menu'

// Stands in for a non-English catalog: every translated row shows its key instead of English.
const t: Translate = (key) => `«${key}»`

function descriptions(agent: string, reported?: { name: string; description?: string }[]) {
  const { commands } = mobileComposerCatalog({
    agent,
    structured: {
      reported: reported?.map((entry) => ({ ...entry, kind: 'command' as const })),
      conversationCommands: ['clear', 'compact'],
      mcpPanel: true
    },
    interactionModeSupported: true,
    t
  })
  return new Map(commands.map((command) => [command.name, command.description]))
}

describe('structured slash descriptions on the phone', () => {
  it('localizes /new and the host-owned rows in an Antigravity chat', () => {
    const rows = descriptions('antigravity')
    expect(rows.get('new')).toBe('«components.native-chat.slashCommandDescriptions.newChat»')
    expect(rows.get('clear')).toBe('«components.native-chat.composer.clearDescription»')
    expect(rows.get('compact')).toBe(
      '«components.native-chat.slashCommandDescriptions.compactContext»'
    )
    expect(rows.get('mcp')).toBe('«components.native-chat.slashCommandDescriptions.mcpManage»')
    expect(rows.get('model')).toBe('«components.native-chat.slashCommandDescriptions.model»')
    expect(rows.get('effort')).toBe('«components.native-chat.slashCommandDescriptions.effort»')
    expect(rows.get('plan')).toBe('«components.native-chat.slashCommandDescriptions.planSwitch»')
  })

  it('localizes /new in a Codex chat', () => {
    expect(descriptions('codex').get('new')).toBe(
      '«components.native-chat.slashCommandDescriptions.newChat»'
    )
  })

  it('offers no /new to a Claude chat', () => {
    const rows = descriptions('claude')
    expect(rows.has('new')).toBe(false)
    expect(rows.get('clear')).toBe('«components.native-chat.composer.clearDescription»')
  })

  it('leaves agent-reported descriptions as the agent wrote them', () => {
    const rows = descriptions('codex', [
      { name: 'ship-preview', description: 'Ship a preview build' },
      { name: '__proto__', description: 'Start a new chat' },
      { name: 'constructor', description: 'toString' }
    ])
    expect(rows.get('ship-preview')).toBe('Ship a preview build')
    expect(rows.get('__proto__')).toBe('Start a new chat')
    expect(rows.get('constructor')).toBe('toString')
  })

  it('keeps namesake agent descriptions when the host does not offer those actions', () => {
    const { commands } = mobileComposerCatalog({
      agent: 'codex',
      structured: {
        reported: [
          { name: 'mcp', description: 'Manage MCP servers', kind: 'command' },
          { name: 'compact', description: 'Compact conversation context', kind: 'command' }
        ],
        conversationCommands: []
      },
      t
    })
    const rows = new Map(commands.map((command) => [command.name, command.description]))
    expect(rows.get('mcp')).toBe('Manage MCP servers')
    expect(rows.get('compact')).toBe('Compact conversation context')
  })

  it('localizes known Antigravity built-in descriptions only for Antigravity chats', () => {
    const reported = [
      { name: 'goal', description: 'Run until the specified goal is completely finished.' },
      { name: 'plan', description: 'Plan carefully before executing a task.' },
      { name: 'grill-me', description: 'Interview me to align on a plan.' },
      { name: 'schedule', description: 'Custom user schedule command' },
      { name: '__proto__', description: 'Run until the specified goal is completely finished.' },
      { name: 'constructor', description: 'toString' }
    ]
    const { commands: agyCommands } = mobileComposerCatalog({
      agent: 'antigravity',
      structured: {
        reported: reported.map((entry) => ({ ...entry, kind: 'command' as const })),
        conversationCommands: ['clear', 'compact'],
        mcpPanel: true
      },
      interactionModeSupported: false,
      t
    })
    const agyRows = new Map(agyCommands.map((command) => [command.name, command.description]))
    expect(agyRows.get('goal')).toBe(
      '«components.native-chat.slashCommandDescriptions.antigravityGoal»'
    )
    expect(agyRows.get('plan')).toBe(
      '«components.native-chat.slashCommandDescriptions.antigravityPlan»'
    )
    expect(agyRows.get('grill-me')).toBe(
      '«components.native-chat.slashCommandDescriptions.antigravityGrillMe»'
    )
    expect(agyRows.get('schedule')).toBe('Custom user schedule command')
    expect(agyRows.get('__proto__')).toBe('Run until the specified goal is completely finished.')
    expect(agyRows.get('constructor')).toBe('toString')

    const { commands: agyWithModes } = mobileComposerCatalog({
      agent: 'antigravity',
      structured: {
        reported: [
          {
            name: 'compact',
            description:
              'Compact the conversation now (summarize history to free up the context window).',
            kind: 'command'
          },
          { name: 'plan', description: 'Plan carefully before executing a task.', kind: 'command' }
        ],
        conversationCommands: ['clear']
      },
      interactionModeSupported: true,
      t
    })
    const agyModeRows = new Map(agyWithModes.map((command) => [command.name, command.description]))
    expect(agyModeRows.get('compact')).toBe(
      '«components.native-chat.slashCommandDescriptions.antigravityCompact»'
    )
    expect(agyModeRows.get('plan')).toBe(
      '«components.native-chat.slashCommandDescriptions.planSwitch»'
    )

    const claudeRows = descriptions('claude', [
      { name: 'goal', description: 'Run until the specified goal is completely finished.' },
      { name: 'grill-me', description: 'Interview me to align on a plan.' }
    ])
    expect(claudeRows.get('goal')).toBe('Run until the specified goal is completely finished.')
    expect(claudeRows.get('grill-me')).toBe('Interview me to align on a plan.')

    const codexRows = descriptions('codex', [
      { name: 'browser', description: 'Invoke a browser agent for web tasks.' },
      { name: 'grill-me', description: 'Interview me to align on a plan.' }
    ])
    expect(codexRows.get('browser')).toBe('Invoke a browser agent for web tasks.')
    expect(codexRows.get('grill-me')).toBe('Interview me to align on a plan.')
  })

  it('classifies installed namesake skills before localizing Antigravity descriptions', () => {
    const installedSkill: DiscoveredSkill = {
      id: 'skill:grill-me',
      name: 'grill-me',
      description: 'Interview me to align on a plan.',
      providers: ['agent-skills'],
      sourceKind: 'home',
      sourceLabel: 'Shared skills',
      rootPath: '/home/user/.agents/skills',
      directoryPath: '/home/user/.agents/skills/grill-me',
      skillFilePath: '/home/user/.agents/skills/grill-me/SKILL.md',
      installed: true,
      updatedAt: null
    }
    const catalog = mobileComposerCatalog({
      agent: 'antigravity',
      structured: {
        reported: [
          {
            name: 'goal',
            description: 'Run until the specified goal is completely finished.',
            kind: 'command'
          },
          { name: 'grill-me', description: 'Interview me to align on a plan.', kind: 'command' }
        ],
        conversationCommands: ['clear', 'compact'],
        mcpPanel: true
      },
      discovery: { status: 'ready', skills: [installedSkill] },
      interactionModeSupported: false,
      t
    })
    const rows = new Map(catalog.commands.map((command) => [command.name, command]))
    expect(rows.get('goal')?.description).toBe(
      '«components.native-chat.slashCommandDescriptions.antigravityGoal»'
    )
    expect(rows.get('grill-me')?.kindUnspecified).toBe(true)
    expect(rows.get('grill-me')?.description).toBe('Interview me to align on a plan.')
    expect(mobileComposerSkillTokens(catalog).has('/grill-me')).toBe(true)
  })
})
