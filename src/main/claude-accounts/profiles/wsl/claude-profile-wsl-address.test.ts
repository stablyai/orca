import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { prepareClaudeProfileDirectory } from '../claude-profile-paths'
import { checkCopiedAddress } from '../setup/claude-profile-copied-address'
import { wslClaudeProfile } from './claude-profile-wsl-paths'

it.skipIf(process.platform === 'win32')(
  'checks guest credentials only for an unpaired address and retries unknown captures',
  async () => {
    const home = mkdtempSync(join(tmpdir(), 'guest-'))
    try {
      const { dataRoot, profile } = wslClaudeProfile(home, 'Ubuntu', 'saved')
      prepareClaudeProfileDirectory(dataRoot, profile, home)()
      const file = join(profile.home, 'settings.json')
      const marker = join(dirname(profile.home), 'address-checked.json')
      const address = 'http://127.0.0.1:8099'
      const original = JSON.stringify({ env: { ANTHROPIC_BASE_URL: address } })
      writeFileSync(file, original)
      const capture = vi.fn<() => Promise<NodeJS.ProcessEnv | null>>().mockResolvedValue(null)
      const check = (defaults = {}) =>
        checkCopiedAddress(profile, dataRoot, home, capture, defaults)
      expect(await check()).toBe('retry')
      capture.mockResolvedValue({ ANTHROPIC_API_KEY: 'fixture' })
      expect(await check()).toBe('done')
      capture.mockResolvedValue({})
      await check({ ANTHROPIC_AUTH_TOKEN: 'fixture' })
      expect(readFileSync(file, 'utf8') === original).toBe(true)
      expect(existsSync(marker)).toBe(false)
      await check()
      expect(JSON.parse(readFileSync(file, 'utf8')).env.ANTHROPIC_BASE_URL).toBe('')
      expect(existsSync(marker)).toBe(true)
      capture.mockClear()
      await check()
      for (const env of [{ ANTHROPIC_BASE_URL: address, ANTHROPIC_API_KEY: 'fixture' }, {}]) {
        rmSync(marker)
        const contents = JSON.stringify({ env })
        writeFileSync(file, contents)
        await check()
        expect(readFileSync(file, 'utf8') === contents).toBe(true)
        expect(existsSync(marker)).toBe(true)
      }
      expect(capture).not.toHaveBeenCalled()
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }
)
