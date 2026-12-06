import { createHash } from 'node:crypto'
import { lstat, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as workerModule from './worker'

test('a save through an instruction link preserves the link and rejects a stale draft', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'context-save-')))
  const target = join(root, 'policy.md')
  const entry = join(root, 'AGENTS.md')
  const workspaceId = 'folder:example'
  try {
    await writeFile(target, 'Before\n')
    await symlink(target, entry, 'file')
    const host = mockHost({
      capabilities: ['workspace:read', 'workspace:write'],
      results: {
        'workspace.readContext': { workspaceId, branch: '', displayName: 'Example', terminals: [] },
        'editor.open': { opened: true },
        'workspace.list': {
          workspaces: [
            {
              id: workspaceId,
              kind: 'folder',
              name: 'Example',
              path: root,
              branch: null,
              hostId: null
            }
          ],
          truncated: false
        }
      }
    })
    const worker = await mountWorker(workerModule, { host })
    try {
      const workspaceKey = await worker.request('context.current', {})
      assert.ok(workspaceKey)
      const source = { workspaceKey, entry, target }
      assert.deepEqual(await worker.request('context.open', source), { kind: 'tab' })
      assert.deepEqual(host.callsOf('editor.open'), [
        { workspaceId: 'folder:example', path: 'policy.md' }
      ])
      const digest = createHash('sha256').update('Before\n').digest('hex')
      await worker.request('context.save', { ...source, digest, text: 'After\n' })
      assert.ok((await lstat(entry)).isSymbolicLink())
      assert.equal(await readFile(target, 'utf8'), 'After\n')
      await assert.rejects(
        worker.request('context.save', { ...source, digest, text: 'Stale' }),
        /changed on disk/
      )
      assert.equal(await readFile(target, 'utf8'), 'After\n')
    } finally {
      await worker.deactivate()
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
