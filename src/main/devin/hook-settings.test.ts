import { expect, it } from 'vitest'
import {
  applyDevinManagedHooks,
  DEVIN_EVENTS,
  getDevinWindowsPowerShellCommand
} from './hook-settings'

it('attaches the native powershell command to every managed hook entry', () => {
  const scriptPath = 'C:\\Users\\test\\.orca\\agent-hooks\\devin-hook.cmd'
  const command = 'C:/Users/test/.orca/agent-hooks/devin-hook.cmd'
  const powershell = getDevinWindowsPowerShellCommand(scriptPath)

  const next = applyDevinManagedHooks({}, command, 'devin-hook.cmd', powershell)

  expect(powershell).toBe(`& '${scriptPath}'`)
  for (const event of DEVIN_EVENTS) {
    const entry = next.hooks?.[event.eventName]?.at(-1)?.hooks?.[0]
    expect(entry?.command).toBe(command)
    expect(entry?.powershell).toBe(powershell)
  }
})

it('escapes single quotes in the powershell command path', () => {
  expect(getDevinWindowsPowerShellCommand("C:\\Users\\o'neil\\devin-hook.cmd")).toBe(
    "& 'C:\\Users\\o''neil\\devin-hook.cmd'"
  )
})

it('omits the powershell field for remote posix installs', () => {
  const next = applyDevinManagedHooks({}, 'sh ~/.orca/agent-hooks/devin-hook.sh', 'devin-hook.sh')

  for (const event of DEVIN_EVENTS) {
    const entry = next.hooks?.[event.eventName]?.at(-1)?.hooks?.[0]
    expect(entry).not.toHaveProperty('powershell')
  }
})
