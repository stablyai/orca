import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ComposioIngressStore } from './composio-events-ingress'

const INGRESS = { automationId: 'automation-b', hookId: 'hook-b', signed: true }

describe('ComposioIngressStore', () => {
  let dir: string
  let file: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-composio-events-'))
    file = join(dir, 'composio-events.json')
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('keeps a corrupt file aside and still saves the next hook', async () => {
    const truncated = '{"projects":{"project-a":{"automationId":"automation-a"'
    writeFileSync(file, truncated)
    const store = new ComposioIngressStore(file)

    await store.write('project-b', INGRESS)

    expect(await store.read('project-b')).toEqual(INGRESS)
    const aside = readdirSync(dir).filter((name) => name.includes('.corrupt-'))
    expect(aside.map((name) => readFileSync(join(dir, name), 'utf8'))).toEqual([truncated])
  })

  // A link to itself can't be read, even by root, yet a rename would replace it.
  it.skipIf(process.platform === 'win32')('leaves a file it cannot read in place', async () => {
    symlinkSync(file, file)
    const store = new ComposioIngressStore(file)

    await expect(store.read('project-b')).rejects.toThrow('ELOOP')
    await expect(store.write('project-b', INGRESS)).rejects.toThrow('ELOOP')
    await expect(store.write('project-b', null)).rejects.toThrow('ELOOP')
    expect(await store.byHook('hook-b')).toBeNull()
    expect(() => readFileSync(file)).toThrow('ELOOP')
  })
})
