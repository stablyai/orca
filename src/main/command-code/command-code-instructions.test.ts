import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { deliverCommandCodeInstructions } from './command-code-instructions'

describe('Command Code standing instructions', () => {
  it('writes a per-chat mod that appends the exact instructions text', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'orca-command-code-instructions-'))
    try {
      const launch = await deliverCommandCodeInstructions.launch({
        text: 'Always end replies with "BANANA".',
        env: {},
        cwd: folder,
        file: async () => '',
        folder: async () => '',
        emptyFolder: async () => folder,
        version: null
      })
      const modPath = join(folder, 'orca-instructions.ts')
      expect(launch?.args).toEqual(['--mod', modPath])
      const mod = await readFile(modPath, 'utf8')
      expect(mod).toContain('appendSystemPrompt')
      expect(mod).toContain(JSON.stringify('Always end replies with "BANANA".'))
      await launch?.release?.()
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  })
})
