import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile
} from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  removeFolderContextFile,
  writeFolderContextFile,
  writeFolderContextFileResolved
} from './acp-folder-context-file'
import { acquireFolderContextSlotChainForDirs, folderChainDirs } from './acp-folder-context-slots'

// Runs once right after the next read of the context file, as a user's editor saving meanwhile.
let saveAfterNextRead: (() => Promise<void>) | null = null
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof FsPromises>()
  return {
    ...fs,
    readFile: async (...args: Parameters<typeof fs.readFile>) => {
      const content = await fs.readFile(...args)
      const save = saveAfterNextRead
      saveAfterNextRead = null
      await save?.()
      return content
    }
  }
})

const HERMES_CONTEXT_FILE = '.hermes.md'
const writeHermesContextFile = (cwd: string, text: string) =>
  writeFolderContextFile(cwd, HERMES_CONTEXT_FILE, 'Hermes', text)

let dir = ''
let previousUmask = 0
beforeEach(async () => {
  // A permissive umask, as a login shell often has, so a kept 0644 mode would show.
  previousUmask = process.umask(0o022)
  dir = await mkdtemp(join(tmpdir(), 'hermes-context-'))
})
afterEach(async () => {
  process.umask(previousUmask)
  saveAfterNextRead = null
  await rm(dir, { recursive: true, force: true })
})

describe('Hermes context file', () => {
  it('keeps a user-written file and refreshes only Orca block on each launch', async () => {
    const path = join(dir, HERMES_CONTEXT_FILE)
    await writeFile(path, 'My own rules.\n')
    await writeHermesContextFile(dir, 'first text')
    await writeHermesContextFile(dir, 'second text')
    const content = await readFile(path, 'utf8')
    expect(content.startsWith('My own rules.')).toBe(true)
    expect(content).toContain('second text')
    expect(content).not.toContain('first text')
  })

  it('replaces a file Orca wrote', async () => {
    await writeHermesContextFile(dir, 'first text')
    await writeHermesContextFile(dir, 'second text')
    const content = await readFile(join(dir, HERMES_CONTEXT_FILE), 'utf8')
    expect(content).toContain('second text')
    expect(content).not.toContain('first text')
  })

  it.skipIf(process.platform === 'win32').each([
    ['a user-written file', 'My own rules.\n'],
    [
      'a file Orca wrote',
      '<!-- Orca writes this file for Hermes chats in this folder; edits are replaced. -->\n\nold\n'
    ],
    [
      'a file that already holds the text',
      '<!-- Orca writes this file for Hermes chats in this folder; edits are replaced. -->\n\nprivate text\n'
    ]
  ])('makes %s that others could read private once it carries the text', async (_, content) => {
    const path = join(dir, HERMES_CONTEXT_FILE)
    await writeFile(path, content, { mode: 0o644 })
    await chmod(path, 0o644)
    await writeHermesContextFile(dir, 'private text')
    expect(await readFile(path, 'utf8')).toContain('private text')
    expect((await stat(path)).mode & 0o777).toBe(0o600)
  })

  it.skipIf(process.platform === 'win32')('leaves a symlink and its target alone', async () => {
    const target = join(dir, 'AGENTS.md')
    await writeFile(target, 'Important rules.\n')
    await symlink(target, join(dir, HERMES_CONTEXT_FILE))
    await writeHermesContextFile(dir, 'text')
    expect((await lstat(join(dir, HERMES_CONTEXT_FILE))).isSymbolicLink()).toBe(true)
    expect(await readFile(target, 'utf8')).toBe('Important rules.\n')
  })

  it.skipIf(process.platform === 'win32')('writes nothing through a linked folder', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'kimi-outside-'))
    try {
      await symlink(outside, join(dir, '.kimi-code'))
      await writeFolderContextFile(dir, '.kimi-code/AGENTS.md', 'Kimi Code', 'private text')
      await expect(readFile(join(outside, 'AGENTS.md'), 'utf8')).rejects.toThrow()
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  it.skipIf(process.platform === 'win32')('leaves a dangling symlink alone', async () => {
    await symlink(join(dir, 'missing.md'), join(dir, HERMES_CONTEXT_FILE))
    await writeHermesContextFile(dir, 'text')
    expect((await lstat(join(dir, HERMES_CONTEXT_FILE))).isSymbolicLink()).toBe(true)
  })

  it('keeps notes under a stray begin marker and handles CRLF files', async () => {
    const path = join(dir, HERMES_CONTEXT_FILE)
    await writeFile(path, 'intro\r\n<!-- orca:begin -->\r\nKEEP ME\r\n')
    await writeHermesContextFile(dir, 'first')
    await writeHermesContextFile(dir, 'second')
    const content = await readFile(path, 'utf8')
    expect(content).toContain('KEEP ME')
    expect(content).toContain('second')
    expect(content).not.toContain('first')
  })

  it('keeps notes between a complete block and a trailing stray end marker', async () => {
    const path = join(dir, HERMES_CONTEXT_FILE)
    await writeFile(
      path,
      'intro\n<!-- orca:begin -->\nold\n<!-- orca:end -->\nKEEP ME\n<!-- orca:end -->\n'
    )
    await writeHermesContextFile(dir, 'fresh')
    const content = await readFile(path, 'utf8')
    expect(content).toContain('KEEP ME')
    expect(content).toContain('fresh')
    expect(content).not.toContain('old')
  })
})

it("takes Orca's text back out of a context file and keeps the user's", async () => {
  const orcaOwn = join(dir, 'own')
  await mkdir(orcaOwn)
  await writeFolderContextFile(orcaOwn, 'GEMINI.md', 'Gemini', 'bot preamble')
  await removeFolderContextFile(orcaOwn, 'GEMINI.md', 'Gemini')
  await expect(lstat(join(orcaOwn, 'GEMINI.md'))).rejects.toThrow()

  await writeFile(join(dir, 'GEMINI.md'), 'My own rules.\n')
  await writeFolderContextFile(dir, 'GEMINI.md', 'Gemini', 'bot preamble')
  await removeFolderContextFile(dir, 'GEMINI.md', 'Gemini')
  expect(await readFile(join(dir, 'GEMINI.md'), 'utf8')).toBe('My own rules.\n')
})

it('reports Orca text verifiably gone after removal', async () => {
  await writeFolderContextFile(dir, 'GEMINI.md', 'Gemini', 'bot preamble')
  await expect(removeFolderContextFile(dir, 'GEMINI.md', 'Gemini')).resolves.toBe(true)

  await writeFile(join(dir, 'GEMINI.md'), 'My own rules.\n')
  await writeFolderContextFile(dir, 'GEMINI.md', 'Gemini', 'bot preamble')
  await expect(removeFolderContextFile(dir, 'GEMINI.md', 'Gemini')).resolves.toBe(true)
  expect(await readFile(join(dir, 'GEMINI.md'), 'utf8')).toBe('My own rules.\n')
})

it('reports false when a save lands on every pass so Orca block stays', async () => {
  const path = join(dir, 'GEMINI.md')
  await writeFile(path, 'My own rules.\n')
  await writeFolderContextFile(dir, 'GEMINI.md', 'Gemini', 'bot preamble')
  const withBlock = await readFile(path, 'utf8')
  let saves = 0
  const arm = () => {
    saveAfterNextRead = () => writeFile(path, `${withBlock}# save ${++saves}\n`).then(arm)
  }
  arm()
  await expect(removeFolderContextFile(dir, 'GEMINI.md', 'Gemini')).resolves.toBe(false)
  expect(await readFile(path, 'utf8')).toContain('bot preamble')
  saveAfterNextRead = null
})

it('treats stacked header+block files as one owned range and removes them whole', async () => {
  const path = join(dir, 'AGENTS.md')
  await writeFolderContextFile(dir, 'AGENTS.md', 'Mistral Vibe', 'first rules')
  // A second write onto the owned file must not stack a second block.
  await writeFolderContextFile(dir, 'AGENTS.md', 'Mistral Vibe', 'second rules')
  const content = await readFile(path, 'utf8')
  expect(content.match(/<!-- orca:begin -->/g)).toHaveLength(1)
  expect(content).toContain('second rules')
  expect(content).not.toContain('first rules')
  await expect(removeFolderContextFile(dir, 'AGENTS.md', 'Mistral Vibe')).resolves.toBe(true)
  await expect(lstat(path)).rejects.toThrow()
})

it('owns a literal stacked header+block+block file as one range', async () => {
  const path = join(dir, 'AGENTS.md')
  const head =
    '<!-- Orca writes this file for Mistral Vibe chats in this folder; edits are replaced. -->\n\n'
  await writeFile(
    path,
    `${head}<!-- orca:begin -->\nold\n<!-- orca:end -->\n<!-- orca:begin -->\nolder\n<!-- orca:end -->\n`
  )
  await expect(removeFolderContextFile(dir, 'AGENTS.md', 'Mistral Vibe')).resolves.toBe(true)
  await expect(lstat(path)).rejects.toThrow()
  // A later write onto the stacked file replaces the whole owned range with one block.
  await writeFile(
    path,
    `${head}<!-- orca:begin -->\nold\n<!-- orca:end -->\n<!-- orca:begin -->\nolder\n<!-- orca:end -->\n`
  )
  await writeFolderContextFile(dir, 'AGENTS.md', 'Mistral Vibe', 'fresh')
  const content = await readFile(path, 'utf8')
  expect(content.match(/<!-- orca:begin -->/g)).toHaveLength(1)
  expect(content).toContain('fresh')
})

it('gives an empty user file back byte-for-byte after Orca text is taken out', async () => {
  const path = join(dir, 'GEMINI.md')
  await writeFile(path, '')
  await writeFolderContextFile(dir, 'GEMINI.md', 'Gemini', 'bot preamble')
  expect(await readFile(path, 'utf8')).toContain('bot preamble')
  await removeFolderContextFile(dir, 'GEMINI.md', 'Gemini')
  expect(await readFile(path, 'utf8')).toBe('')
})

it('write reports whether it placed the text', async () => {
  await expect(writeFolderContextFile(dir, 'AGENTS.md', 'Mistral Vibe', 'rules')).resolves.toBe(
    true
  )
})

it.skipIf(process.platform === 'win32')(
  'write reports false and leaves a symlink untouched',
  async () => {
    const real = join(dir, 'real.md')
    await writeFile(real, 'user content\n')
    await symlink(real, join(dir, 'AGENTS.md'))
    await expect(writeFolderContextFile(dir, 'AGENTS.md', 'Mistral Vibe', 'rules')).resolves.toBe(
      false
    )
    expect((await lstat(join(dir, 'AGENTS.md'))).isSymbolicLink()).toBe(true)
    expect(await readFile(real, 'utf8')).toBe('user content\n')
  }
)

it('a removal targeted at the placed text removes exactly that block', async () => {
  const path = join(dir, 'AGENTS.md')
  await writeFolderContextFile(dir, 'AGENTS.md', 'Mistral Vibe', 'chat A rules')
  await expect(
    removeFolderContextFile(dir, 'AGENTS.md', 'Mistral Vibe', undefined, 'chat A rules')
  ).resolves.toBe(true)
  await expect(lstat(path)).rejects.toThrow()
})

it('a targeted removal that outlives its caller leaves a later chat’s block alone', async () => {
  const path = join(dir, 'AGENTS.md')
  await writeFolderContextFile(dir, 'AGENTS.md', 'Mistral Vibe', 'chat A rules')
  // A later open replaced the file with its own block before the first open's undo ran late.
  await writeFolderContextFile(dir, 'AGENTS.md', 'Mistral Vibe', 'chat B rules')
  const content = await readFile(path, 'utf8')
  expect(content).toContain('chat B rules')
  await expect(
    removeFolderContextFile(dir, 'AGENTS.md', 'Mistral Vibe', undefined, 'chat A rules')
  ).resolves.toBe(true)
  expect(await readFile(path, 'utf8')).toBe(content)
})

it.skipIf(process.platform === 'win32')(
  'refuses to publish when an ancestor of the chat folder is swapped for a symlink mid-write',
  async () => {
    const base = join(dir, 'base')
    const proj = join(base, 'a', 'proj')
    const evil = join(base, 'evil', 'proj')
    await mkdir(proj, { recursive: true })
    await mkdir(evil, { recursive: true })
    await writeFile(join(proj, 'AGENTS.md'), 'user file\n')
    // The link target mirrors the file, so the read recheck still passes and the swap is caught
    // by the pre-publish realpath guard instead.
    await writeFile(join(evil, 'AGENTS.md'), 'evil file\n')
    const realCwd = await realpath(proj)
    // The next read of the context file triggers a swap of the ancestor a/ for a link to evil/.
    saveAfterNextRead = async () => {
      await rm(join(base, 'a'), { recursive: true, force: true })
      await symlink(join(base, 'evil'), join(base, 'a'))
    }
    await expect(
      writeFolderContextFileResolved(realCwd, 'AGENTS.md', 'Mistral Vibe', 'rules')
    ).rejects.toThrow('left the folder')
    // Nothing was written through the link.
    expect(await readFile(join(evil, 'AGENTS.md'), 'utf8')).toBe('evil file\n')
    saveAfterNextRead = null
  }
)

it('reports raced when a save lands on every write pass', async () => {
  const path = join(dir, 'AGENTS.md')
  await writeFile(path, 'user file\n')
  let saves = 0
  const arm = () => {
    saveAfterNextRead = () => writeFile(path, `user file #${++saves}\n`).then(arm)
  }
  arm()
  await expect(
    writeFolderContextFileResolved(await realpath(dir), 'AGENTS.md', 'Mistral Vibe', 'rules')
  ).resolves.toBe('raced')
  // The user's saves were never replaced.
  expect(await readFile(path, 'utf8')).toContain('user file')
  saveAfterNextRead = null
})

it('reports not-clean when a non-UTF-8 file still carries an ASCII block', async () => {
  const path = join(dir, 'AGENTS.md')
  const text = 'notes \xff\xfe\n<!-- orca:begin -->\nstale\n<!-- orca:end -->\n'
  await writeFile(
    path,
    Uint8Array.from(text, (char) => char.charCodeAt(0))
  )
  await expect(removeFolderContextFile(dir, 'AGENTS.md', 'Mistral Vibe')).resolves.toBe(false)
})

it('reports not-clean when a UTF-16 file still carries an ASCII block', async () => {
  const path = join(dir, 'AGENTS.md')
  const text = '<!-- orca:begin -->\nstale\n<!-- orca:end -->\n'
  const ascii = Array.from(text, (char) => char.charCodeAt(0))
  const utf16le = new Uint8Array([0xff, 0xfe, ...ascii.flatMap((byte) => [byte, 0])])
  await writeFile(path, utf16le)
  await expect(removeFolderContextFile(dir, 'AGENTS.md', 'Mistral Vibe')).resolves.toBe(false)
})

it('write no-ops when the chat folder no longer exists', async () => {
  await rm(dir, { recursive: true, force: true })
  await expect(writeFolderContextFile(dir, 'AGENTS.md', 'Mistral Vibe', 'rules')).resolves.toBe(
    false
  )
})

it('a targeted removal matches placed text that itself carries CR characters', async () => {
  const path = join(dir, 'AGENTS.md')
  // CRLF-sourced standing instructions keep their \r in the placed block.
  await writeFolderContextFile(dir, 'AGENTS.md', 'Mistral Vibe', 'line one\r\nline two')
  await expect(
    removeFolderContextFile(dir, 'AGENTS.md', 'Mistral Vibe', undefined, 'line one\r\nline two')
  ).resolves.toBe(true)
  await expect(lstat(path)).rejects.toThrow()
})

it.skipIf(process.platform === 'win32')(
  'refuses to publish when an intermediate folder is swapped for a symlink mid-write',
  async () => {
    const outside = join(dir, 'outside')
    await mkdir(join(dir, 'sub'))
    await mkdir(outside)
    await writeFile(join(dir, 'sub', 'AGENTS.md'), 'user file\n')
    // The link target holds a file, so the read recheck still passes and the swap is caught by
    // the pre-publish guard instead. The next read of the context file triggers the swap.
    await writeFile(join(outside, 'AGENTS.md'), 'outside file\n')
    saveAfterNextRead = async () => {
      await rm(join(dir, 'sub'), { recursive: true, force: true })
      await symlink(outside, join(dir, 'sub'))
    }
    await expect(
      writeFolderContextFile(dir, 'sub/AGENTS.md', 'Mistral Vibe', 'rules')
    ).rejects.toThrow('left the folder')
    // Nothing was written through the link.
    expect(await readFile(join(outside, 'AGENTS.md'), 'utf8')).toBe('outside file\n')
    saveAfterNextRead = null
  }
)

it('a targeted removal still matches the placed block after a CRLF save', async () => {
  const path = join(dir, 'AGENTS.md')
  await writeFolderContextFile(dir, 'AGENTS.md', 'Mistral Vibe', 'chat A rules')
  // An editor or git saved the whole file with CRLF line endings meanwhile; the header prefix
  // no longer matches byte-for-byte, so the file is not owned, but its block must still go.
  const lf = await readFile(path, 'utf8')
  await writeFile(path, lf.replace(/\n/g, '\r\n'))
  await expect(
    removeFolderContextFile(dir, 'AGENTS.md', 'Mistral Vibe', undefined, 'chat A rules')
  ).resolves.toBe(true)
  const after = await readFile(path, 'utf8')
  expect(after).not.toContain('orca:begin')
  expect(after).not.toContain('chat A rules')
  expect(after).toContain('Orca writes this file')
})

it("leaves every byte around Orca's block as the user wrote it", async () => {
  const path = join(dir, 'GEMINI.md')
  const user = '# Rules\r\n\n```\n    indented code\n```\n  \n'
  await writeFile(path, `${user}<!-- orca:begin -->\nbot preamble\n<!-- orca:end -->\n\tmore\n`)
  await removeFolderContextFile(dir, 'GEMINI.md', 'Gemini')
  expect(await readFile(path, 'utf8')).toBe(`${user}\tmore\n`)
})

it("leaves a file that isn't UTF-8 as it is", async () => {
  const path = join(dir, 'GEMINI.md')
  const bytes = Buffer.from('caf\xe9\n\n<!-- orca:begin -->\nbot\n<!-- orca:end -->\n', 'latin1')
  await writeFile(path, bytes)
  await removeFolderContextFile(dir, 'GEMINI.md', 'Gemini')
  expect(await readFile(path)).toEqual(bytes)
})

it.each([
  ['a file Orca wrote', null],
  ['a file the user wrote', 'My own rules.\n']
])("never replaces a save that lands while Orca's text is taken out of %s", async (_, user) => {
  const path = join(dir, 'GEMINI.md')
  if (user !== null) {
    await writeFile(path, user)
  }
  await writeFolderContextFile(dir, 'GEMINI.md', 'Gemini', 'bot preamble')
  const saved = 'Rules saved meanwhile.\n'
  saveAfterNextRead = () => writeFile(path, saved)
  await removeFolderContextFile(dir, 'GEMINI.md', 'Gemini')
  expect(await readFile(path, 'utf8')).toBe(saved)
  expect(await readdir(dir)).toEqual(['GEMINI.md'])
})

// The production entry point takes a realpath-resolved cwd; tests resolve theirs the same way.
const acquireChain = async (cwd: string, path: string, signal?: AbortSignal) =>
  acquireFolderContextSlotChainForDirs(folderChainDirs(await realpath(cwd)), path, signal)

describe('folderChainDirs', () => {
  it('walks ancestors to the root, dedupes extras, and orders deepest-first by total order', () => {
    const nested = join(dir, 'a', 'b')
    const chain = folderChainDirs(nested, [dir, join(dir, 'vibe-home')])
    expect(chain[0]).toBe(nested)
    expect(chain).toContain(dir)
    expect(chain).toContain(join(dir, 'vibe-home'))
    // dir appears once even though passed as an extra and as an ancestor.
    expect(chain.filter((entry) => entry === dir)).toHaveLength(1)
    // The chain reaches the filesystem root, which is last.
    const last = chain.at(-1)
    expect(last !== undefined && dirname(last)).toBe(last)
    for (let i = 1; i < chain.length; i++) {
      expect(chain[i].split(/[\\/]/).filter(Boolean).length).toBeLessThanOrEqual(
        chain[i - 1].split(/[\\/]/).filter(Boolean).length
      )
    }
    // Case-variant spellings of one folder share a slot key on darwin, so they dedupe there.
    const cased = folderChainDirs(nested, [dir.toUpperCase()])
    if (process.platform === 'darwin') {
      expect(cased.filter((entry) => entry.toLowerCase() === dir.toLowerCase())).toHaveLength(1)
    } else {
      expect(cased).toContain(dir.toUpperCase())
    }
    // NFC vs NFD spellings of one folder share a slot key on darwin; elsewhere they are
    // distinct keys and must order by code units, never compare equal.
    const nfc = join(dir, 'caf\u00e9')
    const nfd = join(dir, 'cafe\u0301')
    const withVariants = folderChainDirs(nested, [nfc, nfd])
    if (process.platform === 'darwin') {
      expect(withVariants.filter((entry) => entry === nfc || entry === nfd)).toHaveLength(1)
    } else {
      const sorted = [...withVariants].sort(
        (a, b) =>
          b.split(/[\\/]/).filter(Boolean).length - a.split(/[\\/]/).filter(Boolean).length ||
          (a < b ? -1 : a > b ? 1 : 0)
      )
      expect(withVariants).toEqual(sorted)
    }
  })
})

describe('folder context slots', () => {
  it('serializes slots for one file until the holder releases', async () => {
    let secondAcquired = false
    const first = await acquireChain(dir, 'AGENTS.md')
    const second = acquireChain(dir, 'AGENTS.md').then((release) => {
      secondAcquired = true
      return release
    })
    // Let the second call's realpath settle; it must still be waiting on the held slot.
    // ast-grep-ignore: test-no-real-time-wait -- proving a waiter stays blocked needs a real window
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(secondAcquired).toBe(false)
    first()
    const secondRelease = await second
    expect(secondAcquired).toBe(true)
    secondRelease()
  })

  it('does not block slots for a different file in the same folder', async () => {
    const first = await acquireChain(dir, 'AGENTS.md')
    const second = await acquireChain(dir, '.hermes.md')
    first()
    second()
  })
})

it('holds the slot for the file in every ancestor folder, so a nested chat cannot read a parent write', async () => {
  const nested = join(dir, 'repo', 'sub')
  await mkdir(nested, { recursive: true })
  const release = await acquireChain(nested, 'AGENTS.md')
  try {
    // A chat in the parent folder must wait on the same AGENTS.md slot the chain holds.
    let parentAcquired = false
    const parent = acquireChain(join(dir, 'repo'), 'AGENTS.md').then((r) => {
      parentAcquired = true
      return r
    })
    // ast-grep-ignore: test-no-real-time-wait -- proving a waiter stays blocked needs a real window
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(parentAcquired).toBe(false)
    release()
    const parentRelease = await parent
    expect(parentAcquired).toBe(true)
    parentRelease()
  } finally {
    release()
  }
})

it('releases every slot in the chain', async () => {
  const nested = join(dir, 'a', 'b')
  await mkdir(nested, { recursive: true })
  const release = await acquireChain(nested, 'AGENTS.md')
  release()
  // After release, both the nested and the ancestor slot are free again.
  const nestedAgain = await acquireChain(nested, 'AGENTS.md')
  nestedAgain()
  const rootAgain = await acquireChain(dir, 'AGENTS.md')
  rootAgain()
})

it('releases a contended slot when the signal aborts while the chain waits on it', async () => {
  const nested = join(dir, 'a', 'b')
  await mkdir(nested, { recursive: true })
  // Hold the leaf slot, so the chain blocks on its very first slot.
  const holder = await acquireChain(nested, 'AGENTS.md')
  try {
    const controller = new AbortController()
    const pending = acquireChain(nested, 'AGENTS.md', controller.signal)
    // Let the chain reach the held leaf slot, then abort while it waits.
    // ast-grep-ignore: test-no-real-time-wait -- proving a waiter stays blocked needs a real window
    await new Promise((resolve) => setTimeout(resolve, 50))
    controller.abort(new Error('stop'))
    await expect(pending).rejects.toThrow('stop')
    // Once the holder releases, the abandoned slot must resolve and release itself:
    // a fresh acquire must succeed, not hang until test timeout.
    holder()
    const again = await acquireChain(nested, 'AGENTS.md')
    again()
  } finally {
    holder()
  }
})

it.skipIf(process.platform === 'win32')(
  'reports not-clean when a stale block is readable through a symlinked context file',
  async () => {
    const real = join(dir, 'real.md')
    await writeFile(real, 'user notes\n<!-- orca:begin -->\nstale bot text\n<!-- orca:end -->\n')
    await symlink(real, join(dir, 'AGENTS.md'))
    // The removal leaves the symlink alone, but the block behind it is still readable.
    await expect(removeFolderContextFile(dir, 'AGENTS.md', 'Gemini')).resolves.toBe(false)
  }
)

const posix = process.platform !== 'win32'
const modeOf = async (path: string) => (await stat(path)).mode & 0o777

it.each([
  ['two final newlines', 'Mine\n\n', 0o644],
  ['no final newline', 'Mine', 0o664],
  ['trailing spaces', 'Mine  \n \n', 0o600],
  ['CRLF', 'Mine\r\n\r\n', 0o644],
  ['CRLF without a final newline', 'One\r\nTwo', 0o444],
  ['an empty file', '', 0o644]
])(
  'gives back a file with %s exactly, after a crash left the text in it too',
  async (_, user, mode) => {
    const path = join(dir, 'AGENTS.md')
    for (const crashed of [false, true]) {
      await writeFile(path, user)
      await chmod(path, mode)
      if (crashed) {
        await writeFolderContextFile(dir, 'AGENTS.md', 'Muse', 'bot preamble')
      }
      await writeFolderContextFile(dir, 'AGENTS.md', 'Muse', 'bot preamble')
      expect(await readFile(path, 'utf8')).toContain('bot preamble')
      if (posix) {
        expect(await modeOf(path)).toBe(0o600)
      }
      await removeFolderContextFile(dir, 'AGENTS.md', 'Muse')
      expect(await readFile(path, 'utf8')).toBe(user)
      if (posix) {
        expect(await modeOf(path)).toBe(mode)
      }
      await rm(path, { force: true })
    }
  }
)

it("keeps what the user saved around Orca's text, and the mode the file had", async () => {
  const path = join(dir, 'AGENTS.md')
  const place = async () => {
    await writeFile(path, 'Mine')
    await chmod(path, 0o644)
    await writeFolderContextFile(dir, 'AGENTS.md', 'Muse', 'bot preamble')
  }
  await place()
  await writeFile(path, `${await readFile(path, 'utf8')}Added below\n`)
  await removeFolderContextFile(dir, 'AGENTS.md', 'Muse')
  expect(await readFile(path, 'utf8')).toBe('Mine\n\nAdded below\n')
  await rm(path)

  // An editor that saves its older copy in place drops the text and the mode recorded with it.
  await place()
  await writeFile(path, 'Saved over')
  await removeFolderContextFile(dir, 'AGENTS.md', 'Muse', 0o644)
  expect(await readFile(path, 'utf8')).toBe('Saved over')
  if (posix) {
    expect(await modeOf(path)).toBe(0o644)
  }
})
