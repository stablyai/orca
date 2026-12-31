import { randomUUID } from 'node:crypto'
import { describe, expect, it, onTestFinished } from 'vitest'
import { loadWindowsSecurity } from '#shared/secure-storage/windows-security-addon'
import { claudeWindowsEntryName } from './claude-windows-credentials'
import { deleteClaudeWindowsEntry } from './claude-windows-entry-removal'

const describeOnWindows = process.platform === 'win32' ? describe : describe.skip

/** Real Credential Manager: a wrong binding or name would delete another login or none. */
describeOnWindows('Claude entry removal against the real addon', () => {
  it('deletes one folder’s whole login and pieces, and nothing else', async () => {
    const loaded = loadWindowsSecurity()
    if ('error' in loaded) {
      throw new Error(`the windows-security addon did not load: ${loaded.error}`)
    }
    const { addon } = loaded
    const [dir, other] = [randomUUID(), randomUUID()].map((id) => `C:\\orca-test\\${id}`)
    const [name, kept] = [dir, other].map(claudeWindowsEntryName)
    const all = [name, `${name}#m`, `${name}#0`, `${name}#1`, `${name}#p`, kept]
    onTestFinished(async () => {
      for (const part of all) {
        await addon.deleteGenericCredentialAsync(part)
      }
    })
    for (const part of all) {
      addon.writeGenericCredential(part, 'claude-code-user', Buffer.from('{"n":2,"l":4000}'))
    }
    expect(Buffer.from((await addon.readGenericCredentialAsync(name))!).toString()).toBe(
      '{"n":2,"l":4000}'
    )
    await deleteClaudeWindowsEntry(dir)
    expect(await Promise.all(all.map((part) => addon.readGenericCredentialAsync(part)))).toEqual([
      null,
      null,
      null,
      null,
      null,
      Buffer.from('{"n":2,"l":4000}')
    ])
    expect(await addon.deleteGenericCredentialAsync(name)).toBe(false)
  })
})
