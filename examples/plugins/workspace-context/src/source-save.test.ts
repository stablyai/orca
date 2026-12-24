import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import fs, {
  lstat,
  mkdtemp,
  open,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { saveSource } from './source-save'

const digest = createHash('sha256').update('Before\n').digest('hex')

const supportsInlineSave =
  process.platform === 'darwin' || (process.platform === 'linux' && existsSync('/usr/bin/getfacl'))

if (!supportsInlineSave) {
  test('an unverified access boundary leaves the original intact', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'context-readonly-')))
    const target = join(root, 'AGENTS.md')
    try {
      await writeFile(target, 'Before\n')
      await assert.rejects(
        saveSource({ entry: target, target, digest, text: 'After' }),
        /permissions/
      )
      assert.equal(await readFile(target, 'utf8'), 'Before\n')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
} else {
  test('a save through an instruction link preserves the link and rejects a stale draft', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'context-save-')))
    const target = join(root, 'policy.md')
    const entry = join(root, 'AGENTS.md')
    try {
      await writeFile(target, 'Before\n')
      await symlink(target, entry, 'file')
      await saveSource({ entry, target, digest, text: 'After\n' })
      assert.ok((await lstat(entry)).isSymbolicLink())
      await assert.rejects(saveSource({ entry, target, digest, text: 'Stale' }), /changed on disk/)
      assert.equal(await readFile(target, 'utf8'), 'After\n')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('a write through an already open file remains recoverable after publication', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'context-recovery-')))
    const target = join(root, 'AGENTS.md')
    try {
      await writeFile(target, 'Before\n')
      const other = await open(target, 'r+')
      try {
        const saved = await saveSource({ entry: target, target, digest, text: 'Draft\n' })
        await other.writeFile('Other editor\n')
        assert.equal(await readFile(saved.recoveryPath, 'utf8'), 'Other editor\n')
        assert.equal(await readFile(target, 'utf8'), 'Draft\n')
      } finally {
        await other.close()
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('an edit landing during file replacement survives a conflicting save', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'context-conflict-')))
    const target = join(root, 'AGENTS.md')
    const rename = fs.rename
    try {
      await writeFile(target, 'Before\n')
      // Interleave the external edit at the filesystem boundary, independent of scheduler timing.
      fs.rename = async (from, to) => {
        if (from === target || to === target) {
          await writeFile(target, 'Other editor\n')
        }
        await rename(from, to)
      }
      syncBuiltinESMExports()
      await assert.rejects(saveSource({ entry: target, target, digest, text: 'Draft\n' }))
      assert.equal(await readFile(target, 'utf8'), 'Other editor\n')
    } finally {
      fs.rename = rename
      syncBuiltinESMExports()
      await rm(root, { recursive: true, force: true })
    }
  })
}

test('a draft that cannot round-trip as editable text leaves the original untouched', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'context-text-')))
  const target = join(root, 'AGENTS.md')
  try {
    await writeFile(target, 'Before\n')
    for (const text of ['before\0after', 'broken\ud800pair']) {
      await assert.rejects(saveSource({ entry: target, target, digest, text }))
      assert.equal(await readFile(target, 'utf8'), 'Before\n')
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
