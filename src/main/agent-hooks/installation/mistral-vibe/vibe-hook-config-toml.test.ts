import { parse as parseToml } from 'smol-toml'
import { describe, expect, it } from 'vitest'
import { isPlainRecord } from '../../../../shared/validation/plain-record'
import {
  applyManagedVibeHooks,
  inspectManagedVibeHooks,
  removeManagedVibeHooks,
  VIBE_MANAGED_HOOKS
} from './vibe-hook-config-toml'

const COMMAND = '/bin/sh "/home/u/.orca/agent-hooks/mistral-vibe-hook.sh"'
const isManaged = (command: string | undefined) =>
  command?.includes('mistral-vibe-hook.sh') === true

const USER_HOOKS = `# my hooks
[[hooks]]
name = "memory"
type = "session_start"
command = "python3 ~/.vibe/hooks/memory.py"
timeout = 30.0
description = "loads notes"
`

type HookTable = { name: string; type: string; match?: string; command: string }
function hooksIn(text: string): HookTable[] {
  const hooks = parseToml(text).hooks
  return (Array.isArray(hooks) ? hooks : []).flatMap((hook) =>
    isPlainRecord(hook)
      ? [
          {
            name: String(hook.name),
            type: String(hook.type),
            match: typeof hook.match === 'string' ? hook.match : undefined,
            command: String(hook.command)
          }
        ]
      : []
  )
}

describe('Vibe hooks.toml', () => {
  it('adds one named entry per event beside the user’s, and keeps theirs byte for byte', () => {
    const next = applyManagedVibeHooks(USER_HOOKS, COMMAND, isManaged)
    expect(next?.installed).toBe(true)
    expect(next!.text.startsWith(USER_HOOKS)).toBe(true)
    const hooks = hooksIn(next!.text)
    expect(hooks.map((hook) => [hook.name, hook.type, hook.match])).toEqual([
      ['memory', 'session_start', undefined],
      ...VIBE_MANAGED_HOOKS.map((hook) => [hook.name, hook.type, hook.match])
    ])
    expect(hooks.slice(1).every((hook) => hook.command === COMMAND)).toBe(true)
    expect([...inspectManagedVibeHooks(next!.text, isManaged).names]).toEqual(
      VIBE_MANAGED_HOOKS.map((hook) => hook.name)
    )
  })

  it('reinstalls in place and removes back to the user’s file', () => {
    const once = applyManagedVibeHooks(USER_HOOKS, COMMAND, isManaged)!.text
    expect(applyManagedVibeHooks(once, COMMAND, isManaged)!.text).toBe(once)
    expect(removeManagedVibeHooks(once, isManaged)).toEqual({ text: USER_HOOKS, changed: true })
    expect(removeManagedVibeHooks(USER_HOOKS, isManaged).changed).toBe(false)
  })

  it('creates the file, and leaves a user entry that only shares the name prefix', () => {
    const created = applyManagedVibeHooks('', COMMAND, isManaged)!.text
    expect(hooksIn(created)).toHaveLength(VIBE_MANAGED_HOOKS.length)
    const lookalike = `[[hooks]]\nname = "orca-status-mine"\ntype = "post_agent"\ncommand = "notify"\n`
    expect(inspectManagedVibeHooks(lookalike, isManaged).present).toBe(false)
  })

  it('refuses to add tables beside an inline hooks array', () => {
    const inline = 'hooks = [{ name = "x", type = "post_agent", command = "y" }]\n'
    expect(applyManagedVibeHooks(inline, COMMAND, isManaged)).toBeNull()
  })
})
