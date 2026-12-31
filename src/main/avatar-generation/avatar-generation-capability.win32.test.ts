import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { probeAvatarGenerationCapability } from './avatar-generation-capability'

// Like Codex, answers `login status` on stderr only.
const FAKE_CODEX = `
if (process.argv[2] === 'features') {
  console.log('image_generation  stable  true')
} else {
  const signedIn = process.env.FAKE_CODEX_SIGNED_IN === '1'
  console.error(signedIn ? 'Logged in using ChatGPT' : 'Not logged in')
  process.exitCode = signedIn ? 0 : 1
}
`

it.runIf(process.platform === 'win32')(
  'reads the Codex sign-in from a Windows job child that answers on stderr',
  async () => {
    const bin = await mkdtemp(join(tmpdir(), 'orca-avatar-probe-'))
    try {
      await writeFile(join(bin, 'codex.cjs'), FAKE_CODEX)
      await writeFile(
        join(bin, 'codex.cmd'),
        `@ECHO off\r\n"${process.execPath}" "%~dp0codex.cjs" %*\r\n`
      )
      const env = Object.fromEntries(
        Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PATH')
      )
      const probe = (signedIn: string) =>
        probeAvatarGenerationCapability(async (agent) =>
          agent === 'codex' ? { ...env, PATH: bin, FAKE_CODEX_SIGNED_IN: signedIn } : null
        )

      expect(await probe('1')).toEqual({ agents: [{ agent: 'codex', status: 'ready' }] })
      expect(await probe('0')).toEqual({ agents: [{ agent: 'codex', status: 'signed-out' }] })
    } finally {
      await rm(bin, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    }
  }
)
