import { expect, it } from 'vitest'
import { followUpEnvironmentFlag } from './follow-up-host-flags'

// A suggested command is pasted into a shell, so `$` and backticks in a host name must stay literal.
it.skipIf(process.platform === 'win32')(
  'quotes a named or ambient environment so a POSIX shell keeps it literal',
  () => {
    const client = { environmentSelector: 'box-$(whoami)-`id`' }
    expect(followUpEnvironmentFlag(new Map([['environment', 'a$HOME`id`']]), client)).toBe(
      " --environment 'a$HOME`id`'"
    )
    expect(followUpEnvironmentFlag(new Map(), client)).toBe(" --environment 'box-$(whoami)-`id`'")
  }
)
