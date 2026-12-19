import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile
} from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeFolderContextFile, writeFolderContextFile } from './acp-folder-context-file'
import { GAJAE_CODE_LAUNCH_SPEC } from '../../gajae-code/gajae-code-acp-launch-spec'
import { acpLaunchInstructions, withAcpSessionOpen } from './acp-instructions'

// Runs once right after the next read of the context file, as a user's editor saving meanwhile.
let saveAfterNextRead: (() => Promise<void>) | null = null
// As when the original group is one this user isn't in.
let chownFails = false
// Permission bits the GJC rules file reports, as for a file another user owns and lets this one read.
let reportedRulesMode: number | null = null
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof FsPromises>()
  return {
    ...fs,
    lstat: async (path: string) => {
      const info = await fs.lstat(path)
      if (reportedRulesMode !== null && path.endsWith('AGENTS.md')) {
        info.mode = (info.mode & ~0o777) | reportedRulesMode
      }
      return info
    },
    chown: async (...args: Parameters<typeof fs.chown>) => {
      if (chownFails) {
        throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
      }
      return fs.chown(...args)
    },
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
  chownFails = false
  reportedRulesMode = null
  vi.restoreAllMocks()
  await rm(dir, { recursive: true, force: true })
})

describe('GJC instruction delivery at ACP open', () => {
  const file = () => join(dir, '.gjc', 'AGENTS.md')
  const launch = async (text: string | null, sessionId = 'chat') =>
    (await acpLaunchInstructions(GAJAE_CODE_LAUNCH_SPEC, dir, {
      sessionId,
      text,
      env: {},
      cwd: dir
    })) ?? {}

  it('refuses the open instead of writing into a symlinked project config', async () => {
    const outside = join(dir, 'outside')
    await mkdir(outside)
    await writeFile(join(outside, 'AGENTS.md'), 'External rules\n')
    await symlink(outside, join(dir, '.gjc'), process.platform === 'win32' ? 'junction' : 'dir')
    await expect(
      withAcpSessionOpen(await launch('private rules'), dir, () => readFile(file(), 'utf8'))
    ).rejects.toThrow('could not publish')
    expect(await readFile(join(outside, 'AGENTS.md'), 'utf8')).toBe('External rules\n')
  })

  it('refuses the open when saves consume all publication attempts', async () => {
    await mkdir(join(dir, '.gjc'))
    await writeFile(file(), 'Initial rules\n')
    let revision = 0
    const save = async () => {
      await writeFile(file(), `User revision ${++revision}\n`)
      saveAfterNextRead = save
    }
    saveAfterNextRead = save
    await expect(
      withAcpSessionOpen(await launch('private rules'), dir, () => readFile(file(), 'utf8'))
    ).rejects.toThrow('could not publish')
    saveAfterNextRead = null
    expect(await readFile(file(), 'utf8')).toMatch(/^User revision \d+\n$/)
  })

  it.skipIf(process.platform === 'win32').each([0o644, 0o640, 0o664])(
    'keeps published instructions private and restores the original mode %i',
    async (mode) => {
      await mkdir(join(dir, '.gjc'))
      await writeFile(file(), 'User rules.\n')
      await chmod(file(), mode)
      await withAcpSessionOpen(await launch('private rules'), dir, async () => {
        expect(await readFile(file(), 'utf8')).toContain('private rules')
        expect((await stat(file())).mode & 0o777).toBe(0o600)
      })
      expect(await readFile(file(), 'utf8')).toBe('User rules.\n')
      expect((await stat(file())).mode & 0o777).toBe(mode)
    }
  )

  it.skipIf(process.platform === 'win32').each([
    ['restores the original mode after a save without the block', null, 0o644],
    ['keeps a mode the user set during the open', 0o640, 0o640]
  ])('%s', async (_name, userMode, expected) => {
    await mkdir(join(dir, '.gjc'))
    await writeFile(file(), 'User rules.\n')
    await chmod(file(), 0o644)
    await withAcpSessionOpen(await launch('private rules'), dir, async () => {
      await writeFile(file(), 'Saved rules.\n')
      if (userMode !== null) {
        await chmod(file(), userMode)
      }
    })
    expect(await readFile(file(), 'utf8')).toBe('Saved rules.\n')
    expect((await stat(file())).mode & 0o777).toBe(expected)
  })

  it.skipIf(process.platform === 'win32')(
    'keeps a block edited during the open private and reports it',
    async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      await mkdir(join(dir, '.gjc'))
      await writeFile(file(), 'User rules.\n')
      await chmod(file(), 0o644)
      await withAcpSessionOpen(await launch('private rules'), dir, async () => {
        await writeFile(file(), (await readFile(file(), 'utf8')).replace('private', 'edited'))
      })
      expect(await readFile(file(), 'utf8')).toContain('edited rules')
      expect((await stat(file())).mode & 0o777).toBe(0o600)
      expect(warn).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ message: expect.stringContaining('could not remove') })
      )
    }
  )

  it.skipIf(process.platform === 'win32')(
    'keeps group bits only when the original group can be restored',
    async () => {
      await mkdir(join(dir, '.gjc'))
      await writeFile(file(), 'User rules.\n')
      await chmod(file(), 0o640)
      chownFails = true
      await withAcpSessionOpen(await launch('private rules'), dir, async () => {})
      expect(await readFile(file(), 'utf8')).toBe('User rules.\n')
      expect((await stat(file())).mode & 0o777).toBe(0o600)
    }
  )

  it.skipIf(process.platform === 'win32')(
    "keeps the restored file readable when another user's file can't be given back",
    async () => {
      await mkdir(join(dir, '.gjc'))
      await writeFile(file(), 'User rules.\n')
      reportedRulesMode = 0o044
      chownFails = true
      await withAcpSessionOpen(await launch('private rules'), dir, async () => {})
      reportedRulesMode = null
      expect((await stat(file())).mode & 0o777).toBe(0o400)
      expect(await readFile(file(), 'utf8')).toBe('User rules.\n')
    }
  )

  it.skipIf(process.platform === 'win32')(
    'keeps the mode of a private file that replaced the published one',
    async () => {
      await mkdir(join(dir, '.gjc'))
      await writeFile(file(), 'User rules.\n')
      await chmod(file(), 0o644)
      await withAcpSessionOpen(await launch('private rules'), dir, async () => {
        const replacement = `${file()}.save`
        await writeFile(replacement, 'Private rules.\n', { mode: 0o600 })
        await rename(replacement, file())
      })
      expect(await readFile(file(), 'utf8')).toBe('Private rules.\n')
      expect((await stat(file())).mode & 0o777).toBe(0o600)
    }
  )

  it.each([
    ['without a save', ''],
    ['after an unrelated save', 'Saved prefix.\n']
  ])("keeps the user's own earlier marker pair byte-identical %s", async (_name, prefix) => {
    const userPair = '<!-- orca:begin -->\nUser notes.\n<!-- orca:end -->\n'
    await mkdir(join(dir, '.gjc'))
    await writeFile(
      file(),
      `User rules.\n${userPair}\n<!-- orca:begin -->\nstale\n<!-- orca:end -->\n`
    )
    await withAcpSessionOpen(await launch('private rules'), dir, async () => {
      const snapshot = await readFile(file(), 'utf8')
      expect(snapshot).toContain(userPair)
      expect(snapshot).toContain('private rules')
      await writeFile(file(), prefix + snapshot)
    })
    expect(await readFile(file(), 'utf8')).toBe(`${prefix}User rules.\n${userPair}`)
  })

  it.skipIf(process.platform === 'win32')(
    'keeps the file mode when a plain open removes a stale block',
    async () => {
      await mkdir(join(dir, '.gjc'))
      await writeFile(file(), 'User rules.\n\n<!-- orca:begin -->\nstale\n<!-- orca:end -->\n')
      await chmod(file(), 0o644)
      await withAcpSessionOpen(await launch(null), dir, async () => {})
      expect(await readFile(file(), 'utf8')).toBe('User rules.\n')
      expect((await stat(file())).mode & 0o777).toBe(0o644)
    }
  )

  it('removes the temporary file when there were no user rules', async () => {
    await withAcpSessionOpen(await launch('private rules'), dir, async () => {
      expect(await readFile(file(), 'utf8')).toContain('private rules')
    })
    await expect(lstat(file())).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('exposes only the opening chat rules, including when a plain chat opens concurrently', async () => {
    await mkdir(join(dir, '.gjc'))
    await writeFile(file(), 'User rules.  \n\n')
    const [first, plain, second] = await Promise.all([
      launch('First private rules', 'first'),
      launch(null, 'plain'),
      launch('Second private rules', 'second')
    ])
    const snapshot = () => readFile(file(), 'utf8')
    const results = await Promise.all(
      [first, plain, second].map((input) => withAcpSessionOpen(input, dir, snapshot))
    )
    expect(results).toEqual([
      'User rules.\n\n<!-- orca:begin -->\nFirst private rules\n<!-- orca:end -->\n',
      'User rules.  \n\n',
      'User rules.\n\n<!-- orca:begin -->\nSecond private rules\n<!-- orca:end -->\n'
    ])
    expect(await snapshot()).toBe('User rules.  \n\n')
  })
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
