import { describe, expect, it } from 'vitest'
import { getSetupConfig } from '../../../../shared/workspace-setup/hooks/orca-hook-setup-config'
import type { Repo } from '../../../../shared/repository/repo-types'
import { buildImportedHookSettings } from './setup-script-prompt'

const repo: Repo = {
  id: 'repo-1',
  path: '/projects/app',
  displayName: 'app',
  badgeColor: 'blue',
  addedAt: 1
}

const candidate = {
  provider: 'package-manager' as const,
  label: 'package manager',
  files: ['package.json'],
  setup: 'pnpm install'
}

describe('buildImportedHookSettings', () => {
  it('does not pin local-only when only a local script exists so clearing it restores orca.yaml', () => {
    const imported = buildImportedHookSettings(repo, candidate, false)
    expect(imported.commandSourcePolicy).toBeUndefined()

    const cleared: Repo = {
      ...repo,
      hookSettings: { ...imported, scripts: { ...imported.scripts, setup: '' } }
    }
    expect(getSetupConfig(cleared, { scripts: { setup: 'make setup' } })).toEqual({
      source: 'yaml',
      command: 'make setup',
      kind: 'setup'
    })
  })
})
