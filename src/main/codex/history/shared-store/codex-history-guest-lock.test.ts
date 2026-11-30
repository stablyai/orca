import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import { expect, it } from 'vitest'
import { CodexHistoryGuestLock } from './codex-history-guest-lock'

it('excludes another guest process and releases publication ownership when an owner dies', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-codex-history-lock-'))
  const file = join(dir, 'publish.sqlite')
  const lock = new CodexHistoryGuestLock(file)
  const module = new URL('./codex-history-guest-lock.ts', import.meta.url)
  const child = spawnProcess({
    program: process.execPath,
    args: [
      '--input-type=module',
      '-e',
      `
      import { CodexHistoryGuestLock } from ${JSON.stringify(module.href)};
      const lock = new CodexHistoryGuestLock(process.argv[1]);
      await lock.run(async () => {
        process.stdout.write('held');
        process.stdin.resume();
        await new Promise((resolve) => process.stdin.once('end', resolve));
      });
      lock.close();
    `,
      file
    ]
  })
  const closed = once(child, 'close')
  void closed.catch(() => {})
  child.stderr.resume()
  try {
    const ready = await Promise.race([once(child.stdout, 'data'), closed])
    expect(String(ready[0])).toBe('held')
    expect(await lock.run(async () => 'published')).toBeNull()
    child.kill('SIGKILL')
    await closed
    expect(await lock.run(async () => 'published')).toBe('published')
  } finally {
    child.stdin.end()
    await closed.catch(() => {})
    lock.close()
    await rm(dir, { recursive: true, force: true })
  }
})
