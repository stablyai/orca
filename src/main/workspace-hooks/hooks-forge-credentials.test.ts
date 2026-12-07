import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { runHook } from './hooks'
import { makeHookTestRepo } from './hooks-test-fixtures'

let cwd: string | null = null

afterEach(() => {
  vi.unstubAllEnvs()
  if (cwd) {
    rmSync(cwd, { recursive: true, force: true })
    cwd = null
  }
})

// orca.yaml setup and archive scripts are repo content an agent can edit (#44365).
it.skipIf(process.platform === 'win32')(
  "keeps Orca's forge credentials out of orca.yaml hook scripts",
  async () => {
    cwd = mkdtempSync(join(tmpdir(), 'orca-hook-env-'))
    vi.stubEnv('ORCA_AZURE_DEVOPS_TOKEN', 'ado-secret')
    vi.stubEnv('ORCA_BITBUCKET_API_TOKEN', 'bitbucket-secret')
    vi.stubEnv('ORCA_HOOK_PROBE', 'reached')

    const result = await runHook('setup', cwd, makeHookTestRepo(), undefined, undefined, {
      hooks: {
        scripts: {
          setup:
            'printf "%s|%s|%s" "$ORCA_AZURE_DEVOPS_TOKEN" "$ORCA_BITBUCKET_API_TOKEN" "$ORCA_HOOK_PROBE"'
        }
      } as never
    })

    expect(result.success).toBe(true)
    expect(result.output).toContain('||reached')
    expect(result.output).not.toContain('secret')
  }
)
