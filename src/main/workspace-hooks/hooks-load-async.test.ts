import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadHooksAsync, loadHooksDetailedAsync } from './hooks'

const tempDirs: string[] = []

function makeTempRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-hooks-load-'))
  tempDirs.push(dir)
  return dir
}

describe('loadHooksDetailedAsync', () => {
  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()
      if (dir) {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  })

  it('distinguishes missing, unreadable/aborted, and invalid YAML files', async () => {
    const missingRepo = makeTempRepo()
    expect(await loadHooksDetailedAsync(missingRepo)).toEqual({ status: 'missing' })

    const invalidRepo = makeTempRepo()
    writeFileSync(join(invalidRepo, 'orca.yaml'), 'cleanup:\n  rules: [unclosed', 'utf-8')
    expect(await loadHooksDetailedAsync(invalidRepo)).toEqual({ status: 'error' })
    expect(await loadHooksAsync(invalidRepo)).toBeNull()

    const aborted = new AbortController()
    aborted.abort()
    expect(await loadHooksDetailedAsync(missingRepo, { signal: aborted.signal })).toEqual({
      status: 'error'
    })
  })

  it('returns parsed hooks for valid orca.yaml cleanup configuration', async () => {
    const validRepo = makeTempRepo()
    writeFileSync(
      join(validRepo, 'orca.yaml'),
      'cleanup:\n  rules:\n    merged: false\n  regenerable:\n    - "packages/*/generated-assets"\n',
      'utf-8'
    )

    const result = await loadHooksDetailedAsync(validRepo)
    expect(result.status).toBe('ok')
    if (result.status === 'ok') {
      expect(result.hooks?.cleanup?.rules?.merged).toEqual({ enabled: false })
      expect(result.hooks?.cleanup?.regenerable).toEqual(['packages/*/generated-assets'])
    }
  })
})
