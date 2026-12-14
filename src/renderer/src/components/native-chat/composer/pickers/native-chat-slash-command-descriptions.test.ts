import { describe, expect, it } from 'vitest'
import { stripUnsafeDisplayCharacters } from '../../../../../../shared/text/display-text-safety'
import { sliceAtCodeUnitLimit } from '../../../../../../shared/text/surrogate-safe-text-slice'
import { AGENT_SLASH_COMMAND_DESCRIPTIONS } from './native-chat-agent-slash-command-descriptions'
import { ANTIGRAVITY_BUILTIN_SKILL_DESCRIPTIONS } from './native-chat-antigravity-skill-descriptions'
import { ANTIGRAVITY_SLASH_COMMAND_DESCRIPTIONS } from './native-chat-antigravity-slash-command-descriptions'
import { CODEX_SLASH_COMMAND_DESCRIPTIONS } from './native-chat-codex-slash-command-descriptions'
import { COPILOT_SLASH_COMMAND_DESCRIPTIONS } from './native-chat-copilot-slash-command-descriptions'
import { OMP_LIVE_SLASH_COMMAND_DESCRIPTIONS } from './native-chat-omp-live-slash-command-descriptions'
import { OMP_SLASH_COMMAND_DESCRIPTIONS } from './native-chat-omp-slash-command-descriptions'
import { OPENCODE_SLASH_COMMAND_DESCRIPTIONS } from './native-chat-opencode-slash-command-descriptions'
import { ORCA_BUILTIN_SKILL_DESCRIPTIONS } from './native-chat-orca-skill-descriptions'
import type {
  SlashCommandDescriptionCopy,
  SlashCommandDescriptionTranslate
} from './native-chat-slash-command-descriptions'
import {
  localizeBuiltinSkillDescription,
  localizeSlashCommandDescription
} from './native-chat-slash-command-descriptions'

const SLASH_PREFIX = 'components.native-chat.slashCommandDescriptions.'
const SKILL_PREFIX = 'components.native-chat.builtinSkillDescriptions.'
const PICKER_LIMIT = 240

const fakeTranslate: SlashCommandDescriptionTranslate = (key, fallback) => `«${key}|${fallback}»`

function truncateAtPickerLimit(english: string): string {
  return sliceAtCodeUnitLimit(stripUnsafeDisplayCharacters(english), PICKER_LIMIT)
}

describe('localizeSlashCommandDescription', () => {
  it('localizes exact curated command descriptions across every provider table', () => {
    const cases: [string, string, string, string][] = [
      [
        'shared',
        'rename',
        'Rename the current session',
        'components.native-chat.slashCommandDescriptions.renameCurrentSession'
      ],
      [
        'antigravity',
        'goal',
        'Run until the specified goal is completely finished.',
        'components.native-chat.slashCommandDescriptions.antigravityGoal'
      ],
      [
        'antigravity',
        'boost',
        'Invoke the Boost multi-agent orchestrator for complex tasks.',
        'components.native-chat.slashCommandDescriptions.antigravityBoost'
      ],
      [
        'copilot',
        'add-dir',
        'Allow file access to a directory and load its .github skills and agents as trusted configuration',
        'components.native-chat.slashCommandDescriptions.copilotAddDir'
      ],
      [
        'copilot',
        'rubber-duck',
        'Get an independent critique of your current work from the rubber duck agent',
        'components.native-chat.slashCommandDescriptions.copilotRubberDuck'
      ],
      [
        'copilot',
        'context',
        'Show context window token usage for the current model, split into System Prompt, Custom Instructions, System Tools, MCP Tools, Messages, Free Space and Buffer (room reserved for the reply and compaction). Experimental mode adds usage per skill, subagent, MCP server, tool and plugin, and the largest messages.',
        'components.native-chat.slashCommandDescriptions.copilotContext'
      ],
      [
        'omp curated',
        'clear',
        'Clear context while keeping the session',
        'components.native-chat.slashCommandDescriptions.clearKeepSession'
      ],
      [
        'omp live',
        'model',
        'Show current model selection',
        'components.native-chat.slashCommandDescriptions.ompModel'
      ],
      [
        'omp live',
        'autoresearch',
        'Toggle builtin autoresearch mode, or pass off / clear, or a goal message.',
        'components.native-chat.slashCommandDescriptions.ompAutoresearch'
      ],
      [
        'omp live',
        'init',
        'Generate AGENTS.md for current codebase',
        'components.native-chat.slashCommandDescriptions.ompInit'
      ],
      [
        'opencode',
        'init',
        'create/update AGENTS.md',
        'components.native-chat.slashCommandDescriptions.opencodeInit'
      ],
      [
        'opencode',
        'init',
        'guided AGENTS.md setup',
        'components.native-chat.slashCommandDescriptions.opencodeInitGuided'
      ],
      [
        'opencode',
        'review',
        'review changes [commit|branch|pr], defaults to uncommitted',
        'components.native-chat.slashCommandDescriptions.opencodeReview'
      ],
      [
        'opencode',
        'compact',
        'Compact the session',
        'components.native-chat.slashCommandDescriptions.opencodeCompact'
      ],
      [
        'grok',
        'deep-research',
        'Research with bounded parallel agents, cross-check evidence, and write a cited report',
        'components.native-chat.slashCommandDescriptions.grokDeepResearch'
      ],
      [
        'grok',
        'compact',
        'Compress conversation history to save context window',
        'components.native-chat.slashCommandDescriptions.grokCompact'
      ],
      [
        'pi',
        'llama',
        'Manage llama.cpp router models',
        'components.native-chat.slashCommandDescriptions.piLlama'
      ],
      [
        'pi',
        'mcp',
        'Manage MCP servers: sign in, reconnect, enable or disable, and change exposure',
        'components.native-chat.slashCommandDescriptions.piMcp'
      ],
      ['hermes', 'steer', 'Guide', 'components.native-chat.slashCommandDescriptions.hermesSteer']
    ]
    for (const [, name, english, key] of cases) {
      expect(localizeSlashCommandDescription(name, english, fakeTranslate)).toBe(
        fakeTranslate(key, english)
      )
    }
  })

  it('localizes a command description pre-truncated to 240 code units', () => {
    const full =
      'Show context window token usage for the current model, split into System Prompt, Custom Instructions, System Tools, MCP Tools, Messages, Free Space and Buffer (room reserved for the reply and compaction). Experimental mode adds usage per skill, subagent, MCP server, tool and plugin, and the largest messages.'
    expect(full.length).toBeGreaterThan(PICKER_LIMIT)
    const truncated = truncateAtPickerLimit(full)
    expect(truncated.length).toBeLessThanOrEqual(PICKER_LIMIT)
    expect(localizeSlashCommandDescription('context', truncated, fakeTranslate)).toBe(
      fakeTranslate(`${SLASH_PREFIX}copilotContext`, full)
    )
  })

  it('passes through unknown names, unknown descriptions and empty values', () => {
    expect(localizeSlashCommandDescription('unknown', 'Custom command', fakeTranslate)).toBe(
      'Custom command'
    )
    expect(localizeSlashCommandDescription('context', 'Unknown description', fakeTranslate)).toBe(
      'Unknown description'
    )
    const nearLimit = 'x'.repeat(PICKER_LIMIT)
    expect(localizeSlashCommandDescription('context', nearLimit, fakeTranslate)).toBe(nearLimit)
    expect(localizeSlashCommandDescription('context', undefined, fakeTranslate)).toBeUndefined()
    expect(localizeSlashCommandDescription('context', '', fakeTranslate)).toBe('')
  })

  it('does not resolve prototype property names', () => {
    for (const name of ['__proto__', 'constructor', 'toString']) {
      expect(localizeSlashCommandDescription(name, 'custom', fakeTranslate)).toBe('custom')
      expect(localizeSlashCommandDescription(name, 'x'.repeat(PICKER_LIMIT), fakeTranslate)).toBe(
        'x'.repeat(PICKER_LIMIT)
      )
    }
  })
})

describe('built-in skill descriptions', () => {
  const skills: [string, string, string, string][] = [
    [
      'orca',
      'orchestration',
      'Run work in separate Orca worker agents and get their results back. Use when the user invokes /orchestration, asks for Orca workers or supervision (monitor, task DAGs, ask/reply, decision gates), or asks to split, parallelize or fan out code changes across agents, worktrees or branches; use Orca workers for those. Also use when the work needs a different agent (such as Codex from Claude) or its own Orca workspace: "Have Codex (or Claude) review this and report back" means an Orca worker of that agent. Also use when you are a dispatched worker (a prompt with Task and Dispatch IDs: ask, worker_done). Unless the user asks for Orca workers or a named agent, searches, reads and research in your workspace stay with your own subagents, even in parallel. Use `orca-cli` to hand work off with nothing expected back ("hand off", "handover", "give this to another agent", "another worktree"), and for terminal control, shell commands, worktree management, and reading or waiting on terminals.',
      'components.native-chat.builtinSkillDescriptions.orcaOrchestration'
    ],
    [
      'orca',
      'orca-cli',
      'Operate Orca-managed worktrees, folder contexts, terminals, repos, automations, worktree comments, and Orca\'s embedded browser through the `orca` CLI. Use when the user says "$orca-cli", "Orca worktree", "child worktree", "spawn codex/claude in a worktree", "read/wait/send Orca terminal", "handoff" / "handover" / "give this to another agent", "ask/tell/message another agent" (including an agent on a paired Orca server), or "Orca browser". Also use for opening, testing, screenshotting, or checking how a local or external web page renders while working in Orca, unless the user or project names another browser tool; plain HTTP or API calls (curl, fetch) do not need it. Prefer it over raw git worktree, ad hoc PTYs, or Computer Use when Orca state is involved. Use Computer Use only when a visible window needs GUI control that a CLI, filesystem, or API cannot do.',
      'components.native-chat.builtinSkillDescriptions.orcaCli'
    ],
    [
      'antigravity',
      'antigravity-guide',
      'Provides a comprehensive guide, quick reference, and sitemap for Google Antigravity (AGY), including the Antigravity CLI (agy), Antigravity 2.0, Antigravity IDE, Python SDK, slash commands, keybindings, and customizations (skills, rules, MCP, sidecars). Activate this skill when the user asks questions about how to use, configure, or customize Antigravity, AGY, the agy CLI, the Antigravity IDE, or Antigravity 2.0.',
      'components.native-chat.builtinSkillDescriptions.antigravityGuide'
    ],
    [
      'antigravity',
      'run-workflow',
      "How to write and run a dynamic workflow script with the `run_workflow` tool: a Python script that orchestrates many agents with `agent`, `parallel`, `pipeline`, and `phase`. Use when a task splits into many independent or staged pieces of agent work (fan out over files, modules, bugs, or review angles, then aggregate), or when the user asks for a workflow. Don't use for a single delegated task (use a subagent) or for legacy workflow files (see migrate-workflows).",
      'components.native-chat.builtinSkillDescriptions.agyRunWorkflow'
    ],
    [
      'antigravity',
      'swarm',
      "(Preview & Quota Heavy) Run a swarm: several agents working in parallel on one task, each in its own conversation, collaborating through a shared message board. Use when the work splits into pieces that can be done at the same time, or when a second pair of eyes should check the first pair's work.",
      'components.native-chat.builtinSkillDescriptions.agySwarm'
    ]
  ]

  it('localizes exact built-in skill descriptions with or without the skill: prefix', () => {
    for (const [, name, english, key] of skills) {
      expect(localizeBuiltinSkillDescription(name, english, fakeTranslate)).toBe(
        fakeTranslate(key, english)
      )
      expect(localizeBuiltinSkillDescription(`skill:${name}`, english, fakeTranslate)).toBe(
        fakeTranslate(key, english)
      )
    }
  })

  it('localizes built-in skill descriptions pre-truncated to 240 code units', () => {
    for (const [, name, english, key] of skills) {
      expect(english.length).toBeGreaterThan(PICKER_LIMIT)
      const truncated = truncateAtPickerLimit(english)
      expect(localizeBuiltinSkillDescription(name, truncated, fakeTranslate)).toBe(
        fakeTranslate(key, english)
      )
      expect(localizeBuiltinSkillDescription(`skill:${name}`, truncated, fakeTranslate)).toBe(
        fakeTranslate(key, english)
      )
    }
  })

  it('localizes built-in skills when the agent reports them as commands', () => {
    for (const [, name, english, key] of skills) {
      expect(localizeSlashCommandDescription(name, english, fakeTranslate)).toBe(
        fakeTranslate(key, english)
      )
      expect(
        localizeSlashCommandDescription(name, truncateAtPickerLimit(english), fakeTranslate)
      ).toBe(fakeTranslate(key, english))
    }
  })

  it('passes through unknown skills and empty values', () => {
    expect(localizeBuiltinSkillDescription('custom-skill', 'Custom skill', fakeTranslate)).toBe(
      'Custom skill'
    )
    expect(
      localizeBuiltinSkillDescription('skill:custom-skill', 'Custom skill', fakeTranslate)
    ).toBe('Custom skill')
    expect(localizeBuiltinSkillDescription('orchestration', null, fakeTranslate)).toBeNull()
    expect(
      localizeBuiltinSkillDescription('orchestration', undefined, fakeTranslate)
    ).toBeUndefined()
    expect(localizeBuiltinSkillDescription('orchestration', '', fakeTranslate)).toBe('')
    expect(localizeBuiltinSkillDescription('__proto__', 'custom', fakeTranslate)).toBe('custom')
  })
})

describe('slash command description tables', () => {
  it('has unique (name, english) keys and consistent key prefixes in every table', () => {
    const tables: [string, SlashCommandDescriptionCopy, string][] = [
      ['codex', CODEX_SLASH_COMMAND_DESCRIPTIONS, SLASH_PREFIX],
      ['omp', OMP_SLASH_COMMAND_DESCRIPTIONS, SLASH_PREFIX],
      ['opencode', OPENCODE_SLASH_COMMAND_DESCRIPTIONS, SLASH_PREFIX],
      ['antigravity', ANTIGRAVITY_SLASH_COMMAND_DESCRIPTIONS, SLASH_PREFIX],
      ['copilot', COPILOT_SLASH_COMMAND_DESCRIPTIONS, SLASH_PREFIX],
      ['omp-live', OMP_LIVE_SLASH_COMMAND_DESCRIPTIONS, SLASH_PREFIX],
      ['agent', AGENT_SLASH_COMMAND_DESCRIPTIONS, SLASH_PREFIX],
      ['orca-skill', ORCA_BUILTIN_SKILL_DESCRIPTIONS, SKILL_PREFIX],
      ['antigravity-skill', ANTIGRAVITY_BUILTIN_SKILL_DESCRIPTIONS, SKILL_PREFIX]
    ]
    const seen = new Map<string, string>()
    for (const [label, table, prefix] of tables) {
      for (const [name, byDescription] of Object.entries(table)) {
        for (const [english, getCopy] of Object.entries(byDescription)) {
          const identity = `${name}\u0000${english}`
          expect(seen.has(identity), `${label} duplicates ${seen.get(identity)}: ${identity}`).toBe(
            false
          )
          seen.set(identity, label)
          const copy = getCopy(fakeTranslate)
          expect(copy.startsWith(`«${prefix}`)).toBe(true)
          expect(copy.endsWith(`|${english}»`)).toBe(true)
        }
      }
    }
  })
})
