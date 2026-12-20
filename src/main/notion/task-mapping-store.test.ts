import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readNotionTaskMappings, setNotionTaskMapping } from './task-mapping-store'

const source = {
  dataSourceId: '11111111-1111-1111-1111-111111111111',
  dataSourceName: 'Sample tasks',
  statusPropertyId: 'st',
  assigneePropertyId: null,
  priorityPropertyId: null,
  statusBuckets: { a: 'todo' as const }
}

describe('notion task mapping store', () => {
  let home: string

  beforeEach(() => {
    home = mkdtempSync(path.join(tmpdir(), 'notion-mapping-'))
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(home, { recursive: true, force: true })
  })

  it('keeps every write when saves overlap', async () => {
    await Promise.all([
      setNotionTaskMapping({ repoId: null, mapping: source }),
      setNotionTaskMapping({ repoId: 'repo-a', mapping: source }),
      setNotionTaskMapping({ repoId: 'repo-b', mapping: source })
    ])
    await expect(readNotionTaskMappings()).resolves.toEqual({
      default: source,
      repos: { 'repo-a': source, 'repo-b': source }
    })
  })

  it('does not overwrite a corrupt file', async () => {
    mkdirSync(path.join(home, '.orca'), { recursive: true })
    writeFileSync(path.join(home, '.orca', 'notion-task-mappings.json'), '{broken')
    await expect(setNotionTaskMapping({ repoId: null, mapping: source })).resolves.toMatchObject({
      ok: false
    })
    expect(readFileSync(path.join(home, '.orca', 'notion-task-mappings.json'), 'utf8')).toBe(
      '{broken'
    )
  })
})
