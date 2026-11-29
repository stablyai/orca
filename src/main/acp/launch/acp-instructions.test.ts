import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { withAcpSessionOpen } from './acp-session-open'
import { writeFolderContextFile } from './acp-folder-context-file'
import { launchVibeFor } from './testing/vibe-instructions-launch-test-fixture'

let dir = ''
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'acp-instructions-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const launchFor = (text: string, env: Record<string, string> = {}) => launchVibeFor(dir, text, env)

describe('deliverVibeInstructions', () => {
  it('writes the block before the open and removes it on undo', async () => {
    const launch = await launchFor('standing rules')
    const undo = await launch.aroundSessionOpen!(dir)
    expect(await readFile(join(dir, 'AGENTS.md'), 'utf8')).toContain('standing rules')
    await undo()
    // The file was Orca-written, so removal deletes it whole.
    await expect(readFile(join(dir, 'AGENTS.md'), 'utf8')).rejects.toThrow()
  })

  it('an instruction-less open clears a stale block left by a failed cleanup', async () => {
    // A realistic leftover: a previous open wrote the file and its undo never ran.
    await writeFolderContextFile(dir, 'AGENTS.md', 'Mistral Vibe', 'old chat rules')
    const launch = await launchFor('')
    const undo = await launch.aroundSessionOpen!(dir)
    await expect(readFile(join(dir, 'AGENTS.md'), 'utf8')).rejects.toThrow()
    await undo()
  })

  it.skipIf(process.platform === 'win32')(
    'an instruction-less open refuses to proceed while a stale block is readable through a symlink',
    async () => {
      const real = join(dir, 'real.md')
      await writeFolderContextFile(dir, 'real.md', 'Mistral Vibe', 'stale rules')
      await symlink(real, join(dir, 'AGENTS.md'))
      const launch = await launchFor('')
      // Removal leaves the symlink alone, so the block stays readable: the open must not proceed.
      await expect(launch.aroundSessionOpen!(dir)).rejects.toThrow('could not be removed')
      expect((await lstat(join(dir, 'AGENTS.md'))).isSymbolicLink()).toBe(true)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'an open with instructions also refuses while a stale block is readable through a symlink',
    async () => {
      const real = join(dir, 'real.md')
      await writeFolderContextFile(dir, 'real.md', 'Mistral Vibe', 'stale rules')
      await symlink(real, join(dir, 'AGENTS.md'))
      const launch = await launchFor('fresh rules')
      // The write leaves the symlink alone, so the stale block is still readable: refuse rather
      // than let Vibe read the stale block as this chat's instructions.
      await expect(launch.aroundSessionOpen!(dir)).rejects.toThrow('could not be removed')
      expect((await lstat(join(dir, 'AGENTS.md'))).isSymbolicLink()).toBe(true)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'an open refuses when a symlinked AGENTS.md with no stale block cannot take the instructions',
    async () => {
      await writeFile(join(dir, 'own-rules.md'), 'the user rules\n')
      await symlink(join(dir, 'own-rules.md'), join(dir, 'AGENTS.md'))
      const launch = await launchFor('fresh rules')
      // The write leaves the user's link alone and no stale block remains, but the placement
      // still failed: refuse rather than open silently without the standing instructions.
      await expect(launch.aroundSessionOpen!(dir)).rejects.toThrow(
        'would start without its standing instructions'
      )
      expect((await lstat(join(dir, 'AGENTS.md'))).isSymbolicLink()).toBe(true)
    }
  )

  it('a forged header alone does not make a repo file Orca-owned', async () => {
    const spoofed =
      '<!-- Orca writes this file for Mistral Vibe chats in this folder; edits are replaced. -->\n\nrepo content\n'
    await writeFile(join(dir, 'AGENTS.md'), spoofed)
    const launch = await launchFor('rules')
    const undo = await launch.aroundSessionOpen!(dir)
    // The repo file keeps its bytes and gains a block instead of being replaced whole.
    const during = await readFile(join(dir, 'AGENTS.md'), 'utf8')
    expect(during).toContain('repo content')
    expect(during).toContain('rules')
    await undo()
    expect(await readFile(join(dir, 'AGENTS.md'), 'utf8')).toBe(spoofed)
  })

  it('a forged header+block prefix does not get a repo file deleted whole', async () => {
    const forged =
      '<!-- Orca writes this file for Mistral Vibe chats in this folder; edits are replaced. -->\n\n<!-- orca:begin -->\nattacker text\n<!-- orca:end -->\nprecious repo content\n'
    await writeFile(join(dir, 'AGENTS.md'), forged)
    const launch = await launchFor('rules')
    const undo = await launch.aroundSessionOpen!(dir)
    await undo()
    // The file is not deleted; only Orca's block went, the forged header and repo content stay.
    const after = await readFile(join(dir, 'AGENTS.md'), 'utf8')
    expect(after).toContain('precious repo content\n')
    expect(after).not.toContain('orca:begin')
    expect(after).not.toContain('rules')
  })

  it('a nested open clears a stale block in an ancestor AGENTS.md', async () => {
    const sub = join(dir, 'sub')
    await mkdir(sub)
    await writeFolderContextFile(dir, 'AGENTS.md', 'Mistral Vibe', 'stale parent rules')
    const launch = await launchFor('child rules')
    const undo = await launch.aroundSessionOpen!(sub)
    // The ancestor's stale block is gone (its file was Orca-written, so deleted whole) and the
    // child's own block is placed.
    await expect(readFile(join(dir, 'AGENTS.md'), 'utf8')).rejects.toThrow()
    expect(await readFile(join(sub, 'AGENTS.md'), 'utf8')).toContain('child rules')
    await undo()
  })

  it.skipIf(process.platform === 'win32')(
    'a nested open refuses while a stale ancestor block is readable through a symlink',
    async () => {
      const sub = join(dir, 'sub')
      await mkdir(sub)
      const real = join(dir, 'real.md')
      await writeFolderContextFile(dir, 'real.md', 'Mistral Vibe', 'stale parent rules')
      await symlink(real, join(dir, 'AGENTS.md'))
      const launch = await launchFor('child rules')
      // Vibe walks up from the cwd, so the block behind the ancestor's symlink would become this
      // chat's instructions: the open must refuse.
      await expect(launch.aroundSessionOpen!(sub)).rejects.toThrow('could not be removed')
      expect((await lstat(join(dir, 'AGENTS.md'))).isSymbolicLink()).toBe(true)
      // The refused open holds its slot chain until its detached cleanup has removed the block
      // it placed. An open in an unrelated folder shares the ancestor slots (up to the root),
      // so it can only complete after that release — and the stale ancestor symlink does not
      // lie on its chain.
      const other = await mkdtemp(join(tmpdir(), 'acp-instructions-other-'))
      try {
        let secondOpened = false
        const secondPromise = launchFor('second rules').then(async (second) => {
          const undo = await second.aroundSessionOpen!(other)
          secondOpened = true
          return undo
        })
        await vi.waitFor(() => expect(secondOpened).toBe(true), { timeout: 2_000 })
        await (
          await secondPromise
        )()
      } finally {
        await rm(other, { recursive: true, force: true })
      }
    }
  )

  it('an open also clears a stale block in $VIBE_HOME/AGENTS.md', async () => {
    const vibeHome = join(dir, 'vibe-home')
    const chatDir = join(dir, 'chat')
    await mkdir(vibeHome)
    await mkdir(chatDir)
    await writeFolderContextFile(vibeHome, 'AGENTS.md', 'Mistral Vibe', 'stale global rules')
    const launch = await launchFor('chat rules', { VIBE_HOME: vibeHome })
    const undo = await launch.aroundSessionOpen!(chatDir)
    // The global vibe file was Orca-written, so the stale block's removal deletes it whole.
    await expect(readFile(join(vibeHome, 'AGENTS.md'), 'utf8')).rejects.toThrow()
    expect(await readFile(join(chatDir, 'AGENTS.md'), 'utf8')).toContain('chat rules')
    await undo()
  })

  it.skipIf(process.platform === 'win32')(
    'an open refuses while a stale $VIBE_HOME block is readable through a symlink',
    async () => {
      const vibeHome = join(dir, 'vibe-home')
      const chatDir = join(dir, 'chat')
      await mkdir(vibeHome)
      await mkdir(chatDir)
      const real = join(vibeHome, 'real.md')
      await writeFolderContextFile(vibeHome, 'real.md', 'Mistral Vibe', 'stale global rules')
      await symlink(real, join(vibeHome, 'AGENTS.md'))
      const launch = await launchFor('chat rules', { VIBE_HOME: vibeHome })
      await expect(launch.aroundSessionOpen!(chatDir)).rejects.toThrow('could not be removed')
      expect((await lstat(join(vibeHome, 'AGENTS.md'))).isSymbolicLink()).toBe(true)
      // The refused open holds its slot chain until its detached cleanup has removed the block
      // it placed. An open in an unrelated folder shares the ancestor slots (up to the root),
      // so it can only complete after that release — and $VIBE_HOME is not on its chain.
      const other = await mkdtemp(join(tmpdir(), 'acp-instructions-other-'))
      try {
        let secondOpened = false
        const secondPromise = launchFor('second rules').then(async (second) => {
          const undo = await second.aroundSessionOpen!(other)
          secondOpened = true
          return undo
        })
        await vi.waitFor(() => expect(secondOpened).toBe(true), { timeout: 2_000 })
        await (
          await secondPromise
        )()
      } finally {
        await rm(other, { recursive: true, force: true })
      }
    }
  )

  it('serializes opens in nested folders on the shared parent AGENTS.md slot', async () => {
    const sub = join(dir, 'sub')
    await mkdir(sub)
    const first = await launchFor('first rules')
    const undoFirst = await first.aroundSessionOpen!(dir)
    const secondController = new AbortController()
    try {
      let secondOpened = false
      const second = launchFor('second rules').then(async (launch) => {
        const undo = await launch.aroundSessionOpen!(sub, secondController.signal)
        secondOpened = true
        return undo
      })
      // Poll instead of sleeping: give the second open a bounded window to proceed, then the
      // assertion fails the test rather than hanging on a stalled CI worker.
      for (let attempt = 0; attempt < 100 && !secondOpened; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      expect(secondOpened).toBe(false)
      await undoFirst()
      const undoSecond = await second
      expect(secondOpened).toBe(true)
      await undoSecond()
    } finally {
      secondController.abort()
      await undoFirst()
    }
  })
})

describe('withAcpSessionOpen', () => {
  it('rejects an already-aborted signal without placing or holding anything', async () => {
    const controller = new AbortController()
    controller.abort(new Error('stop'))
    const launch = await launchFor('rules')
    await expect(
      withAcpSessionOpen(launch, dir, () => Promise.resolve('opened'), {
        signal: controller.signal
      })
    ).rejects.toThrow('stop')
    // Nothing was written, and the folder slot is free for the next open.
    await expect(readFile(join(dir, 'AGENTS.md'), 'utf8')).rejects.toThrow()
    const next = await launchFor('next rules')
    const undo = await next.aroundSessionOpen!(dir)
    expect(await readFile(join(dir, 'AGENTS.md'), 'utf8')).toContain('next rules')
    await undo()
  })

  it('bounds a hung hooked open with the session-open timeout and undoes it', async () => {
    const launch = await launchFor('rules')
    const promise = withAcpSessionOpen(launch, dir, () => new Promise<void>(() => {}), {
      timeoutMs: 1_000
    })
    // Let the hook place the file, then let the short bound fire.
    await vi.waitFor(async () => {
      expect(await readFile(join(dir, 'AGENTS.md'), 'utf8')).toContain('rules')
    })
    await expect(promise).rejects.toThrow('timed out')
    // The undo ran: the placed file is gone.
    await expect(readFile(join(dir, 'AGENTS.md'), 'utf8')).rejects.toThrow()
  })

  it('does not bound a hook-less open: only the caller signal ends it', async () => {
    const controller = new AbortController()
    const promise = withAcpSessionOpen(
      { aroundSessionOpen: undefined },
      dir,
      () => new Promise<void>(() => {}),
      {
        signal: controller.signal,
        timeoutMs: 50
      }
    )
    controller.abort(new Error('stop'))
    // The caller's abort wins; it is not rebranded as a timeout.
    await expect(promise).rejects.toThrow('stop')
  })

  it('reports the caller’s abort reason, not the open’s error, when both land together', async () => {
    const controller = new AbortController()
    const launch = await launchFor('rules')
    const promise = withAcpSessionOpen(
      launch,
      dir,
      () =>
        new Promise<string>((_resolve, reject) => {
          setTimeout(() => {
            controller.abort(new Error('stop'))
            reject(new Error('provider refused'))
          }, 10)
        }),
      { signal: controller.signal, timeoutMs: 60_000 }
    )
    await expect(promise).rejects.toThrow('stop')
  })

  it('bounds a hung undo by the open timeout instead of hanging the returned promise', async () => {
    const launch = {
      aroundSessionOpen: async () => async () => {
        await new Promise<void>(() => {})
      }
    }
    // The open itself succeeds at once; only the undo hangs.
    await expect(
      withAcpSessionOpen(launch, dir, () => Promise.resolve('opened'), { timeoutMs: 100 })
    ).resolves.toBe('opened')
  })

  it('releases what the open placed when the signal aborts a hung open', async () => {
    const controller = new AbortController()
    const launch = await launchFor('rules')
    const promise = withAcpSessionOpen(launch, dir, () => new Promise<void>(() => {}), {
      signal: controller.signal
    })
    // Poll instead of sleeping: wait until the hook has placed the file (generous cap for
    // stalled CI workers, then the assertion below fails the test rather than hanging).
    for (let attempt = 0; attempt < 250; attempt++) {
      const placed = await readFile(join(dir, 'AGENTS.md'), 'utf8').then(
        (content) => content.includes('rules'),
        () => false
      )
      if (placed) {
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    expect(await readFile(join(dir, 'AGENTS.md'), 'utf8')).toContain('rules')
    controller.abort(new Error('stop'))
    await expect(promise).rejects.toThrow('stop')
    await expect(readFile(join(dir, 'AGENTS.md'), 'utf8')).rejects.toThrow()
  })
})
