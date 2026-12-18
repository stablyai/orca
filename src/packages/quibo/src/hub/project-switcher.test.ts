import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { createProjectSwitcher } from './project-switcher'

const roots: string[] = []

function project(config: string): string {
  const root = mkdtempSync(join(tmpdir(), 'quibo-project-'))
  writeFileSync(join(root, 'workspace.json'), config)
  roots.push(root)
  return root
}

const postgres = '{"postgres":{"dsn":{"env":"APP_DB"}}}'
const env = { APP_DB: 'dbname=sandbox' }

afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })))

describe('project switcher', () => {
  it('never hands out a connection of a project that was switched away', async () => {
    const switcher = createProjectSwitcher({ env })
    const first = await switcher.switchTo(project(postgres))
    const opening = expect(first.postgres?.()).rejects.toThrow('no longer active')
    await switcher.switchTo(project(postgres))
    await opening
    await expect(first.postgres?.()).rejects.toThrow('no longer active')
    await expect(switcher.current()?.postgres?.()).resolves.toBeDefined()
    await switcher.close()
  })

  it('keeps the active project when the next hub is broken', async () => {
    const switcher = createProjectSwitcher({ env })
    const first = await switcher.switchTo(project(postgres))
    await expect(switcher.switchTo(project('not json'))).rejects.toThrow('not valid JSON')
    expect(switcher.current()).toBe(first)
    await expect(first.postgres?.()).resolves.toBeDefined()
    await switcher.close()
  })
})
