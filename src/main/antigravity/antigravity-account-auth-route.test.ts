import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  antigravityAuthForSelectedAccount,
  readAntigravityAccountAuthRoute
} from './antigravity-account-auth-route'

it('applies Cloud routing only to the configured sign-in email and reverses only that route', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-account-auth-route-'))
  try {
    expect(await readAntigravityAccountAuthRoute(root)).toBeNull()
    await writeFile(
      join(root, 'antigravity-account-auth-route.json'),
      JSON.stringify({ email: 'Work@Example.com', project: 'work-project', location: 'global' })
    )
    const route = (await readAntigravityAccountAuthRoute(root))!
    expect(antigravityAuthForSelectedAccount(route, 'work@example.com', undefined)).toEqual({
      method: 'agent-platform',
      gcpProject: 'work-project',
      gcpLocation: 'global'
    })
    expect(
      antigravityAuthForSelectedAccount(route, 'personal@example.net', undefined)
    ).toBeUndefined()
    expect(
      antigravityAuthForSelectedAccount(route, 'personal@example.net', {
        method: 'agent-platform',
        gcpProject: 'work-project'
      })
    ).toEqual({ method: 'oauth-personal' })
    expect(
      antigravityAuthForSelectedAccount(route, 'personal@example.net', {
        method: 'agent-platform',
        gcpProject: 'different-project'
      })
    ).toBeUndefined()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
