import { describe, expect, it } from 'vitest'

import { findCommandSpec, isCommandGroup } from '../arguments/args'
import { assertLocalCwdWorktreeSelector } from '../hosts/local-environment-selector'
import { RuntimeClient } from '../runtime/client'
import { COMMAND_SPECS } from '../specs'
import { formatCommandHelp, formatGroupHelp } from './help'
import { ROOT_HELP_TEXT_SECONDARY } from './root-help-text-secondary'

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

  it('notes that active/current worktree shortcuts are local-only in terminal create and root help', () => {
    const remoteClient = new RuntimeClient('/tmp/orca-unused', 1_000, null, 'box')
    expect(() => assertLocalCwdWorktreeSelector('active', remoteClient)).toThrow(
      'active is a local cwd shortcut and cannot be resolved against a remote runtime.'
    )

    const spec = findCommandSpec(COMMAND_SPECS, ['terminal', 'create'])
    expect(spec).toBeDefined()
    const help = formatCommandHelp(spec!)
    expect(help).toContain('active/current (local only; remote calls need an explicit selector)')
    expect(help).toContain(
      'active and current are local-only worktree shortcuts; with --environment or --pairing-code, pass an explicit server-side selector'
    )
    expect(ROOT_HELP_TEXT_SECONDARY).toContain(
      'active/current (local only; remote calls need an explicit selector)'
    )
  })
})
