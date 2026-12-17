import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { CodexManagedHomeLifecycle } from './codex-managed-home-lifecycle'
import type { CodexManagedHomePath } from './codex-managed-home-path'

const refusingPaths = {
  assert: async () => {
    throw new Error('ownership could not be checked')
  }
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: safeRemove reaches only assert before returning; CodexManagedHomePath is a class.
const lifecycle = new CodexManagedHomeLifecycle(refusingPaths as unknown as CodexManagedHomePath)
const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    chmodSync(root, 0o700)
    rmSync(root, { recursive: true, force: true })
  }
})

// Permission bits do not bind root, and Windows has no search bit.
it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'does not report an unreadable home as removed',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'codex-home-lifecycle-'))
    roots.push(root)
    const home = join(root, 'account-a', 'home')
    mkdirSync(home, { recursive: true })
    writeFileSync(join(home, 'auth.json'), '{}')
    chmodSync(root, 0o000)

    await expect(lifecycle.safeRemove(home, 'account-a')).resolves.toBe('refused')
  }
)
