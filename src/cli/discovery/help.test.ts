import { describe, expect, it } from 'vitest'

import { findCommandSpec, isCommandGroup } from '../arguments/args'
import { COMMAND_SPECS } from '../specs'
import { formatCommandHelp, formatGroupHelp } from './help'
import { formatRootHelp, ROOT_HELP_GROUP_ROWS } from './root-help'

describe('ROOT_HELP_GROUP_ROWS', () => {
  it('names only real commands and groups', () => {
    const commands = ROOT_HELP_GROUP_ROWS.flatMap(({ label }) => {
      const words = label.split(' ')
      const group = words.slice(0, -1)
      return words
        .at(-1)!
        .split('|')
        .map((name) => [...group, name])
    })
    const unknown = commands.filter(
      (path) => !findCommandSpec(COMMAND_SPECS, path) && !isCommandGroup(COMMAND_SPECS, path)
    )
    expect(unknown).toEqual([])
  })
})

describe('formatRootHelp', () => {
  it('lists the commands that group a tab beside the ones that rename it', () => {
    const help = formatRootHelp(COMMAND_SPECS)
    expect(help).toContain('terminal set-group')
    expect(help).toContain('chat set-group')
  })
})

describe('formatGroupHelp', () => {
  it('reaches every command, hidden ones included, from its group typed by name', () => {
    for (const spec of COMMAND_SPECS) {
      for (let depth = 1; depth < spec.path.length; depth++) {
        const group = spec.path.slice(0, depth)
        if (findCommandSpec(COMMAND_SPECS, group)) {
          continue
        }
        expect(isCommandGroup(COMMAND_SPECS, group), group.join(' ')).toBe(true)
      }
    }
    expect(formatGroupHelp(COMMAND_SPECS, ['bot', 'look-around'])).toContain('  set ')
    expect(formatGroupHelp(COMMAND_SPECS, ['bot'])).not.toContain('  look-around set ')
  })
})

describe('formatCommandHelp', () => {
  it("shows terminal wait's --for conditions on terminal wait only", () => {
    const withConditions = COMMAND_SPECS.filter((spec) =>
      formatCommandHelp(spec).includes('exit|tui-idle')
    ).map((spec) => spec.path.join(' '))
    expect(withConditions).toEqual(['terminal wait'])
  })

  it("shows worktree rm's --force removal text on worktree rm only", () => {
    const withRemovalText = COMMAND_SPECS.filter((spec) =>
      formatCommandHelp(spec).includes('does not force branch deletion')
    ).map((spec) => spec.path.join(' '))
    expect(withRemovalText).toEqual(['worktree rm'])
  })

  it.each([
    ['orchestration', 'send'],
    ['worktree', 'create'],
    ['worktree', 'rm'],
    ['agent', 'launch']
  ])('documents every %s %s option', (...path) => {
    const spec = findCommandSpec(COMMAND_SPECS, path)
    expect(spec).toBeDefined()
    const optionsBlock =
      formatCommandHelp(spec!).split('\n\nNotes:')[0]?.split('\nOptions:\n')[1] ?? ''
    const bareFlags = optionsBlock
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => /^--[a-z0-9-]+$/.test(line))
    expect(bareFlags).toEqual([])
  })

  it('describes --force on every command that accepts it', () => {
    const bareForce = COMMAND_SPECS.filter((spec) => spec.allowedFlags.includes('force'))
      .filter((spec) =>
        formatCommandHelp(spec)
          .split('\n')
          .some((line) => line.trim() === '--force')
      )
      .map((spec) => spec.path.join(' '))
    expect(bareForce).toEqual([])
  })

  it('lists valid --types names in orchestration check help', () => {
    const spec = findCommandSpec(COMMAND_SPECS, ['orchestration', 'check'])
    expect(spec).toBeDefined()
    const help = formatCommandHelp(spec!)
    expect(help).toContain(
      'status, dispatch, worker_done, merge_ready, escalation, handoff, decision_gate, question, heartbeat'
    )
  })
})
