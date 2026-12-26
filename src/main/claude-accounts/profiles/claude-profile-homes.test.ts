import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { listClaudeProfileHomesWithCompletenessAsync } from './claude-profile-homes'

it('treats an account directory without a home as complete discovery', async () => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'claude-profile-homes-'))
  const presentHome = join(dataRoot, 'claude-profiles', 'present', 'home')
  try {
    mkdirSync(presentHome, { recursive: true })
    mkdirSync(join(dataRoot, 'claude-profiles', 'orphan'), { recursive: true })

    const result = await listClaudeProfileHomesWithCompletenessAsync(dataRoot)

    expect(result.homes).toEqual([presentHome])
    expect(result.complete).toBe(true)
    expect(result.failure).toBeUndefined()
  } finally {
    rmSync(dataRoot, { recursive: true, force: true })
  }
})
