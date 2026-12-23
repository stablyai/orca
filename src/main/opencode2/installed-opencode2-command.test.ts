import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { aiVaultSessionAfterResumePreparation } from '../../shared/ai-vault/resume/ai-vault-resume-preparation'
import { buildAiVaultLocalResumeStartup } from '../../shared/ai-vault/resume/ai-vault-resume-startup'
import { withInstalledOpenCode2Command } from './installed-opencode2-command'

const SESSION = {
  agent: 'opencode2' as const,
  sessionId: 'ses_1',
  cwd: '/repo',
  codexHome: null,
  filePath: '/data/opencode.db#ses_1'
}

let bin: string

beforeEach(async () => {
  bin = await mkdtemp(join(tmpdir(), 'orca-opencode2-'))
  vi.stubEnv('PATH', bin)
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(bin, { recursive: true, force: true })
})

async function install(name: string, version: string): Promise<void> {
  await writeFile(join(bin, name), `#!/bin/sh\necho "opencode v${version}"\n`)
  await chmod(join(bin, name), 0o755)
}

async function resumeCommand(override?: string): Promise<string> {
  const prepared = await withInstalledOpenCode2Command(SESSION, { useRealCodexHome: false })
  return buildAiVaultLocalResumeStartup({
    session: aiVaultSessionAfterResumePreparation(SESSION, prepared),
    host: { platform: 'linux', codexHome: null, liveShell: undefined },
    settings: override ? { agentCmdOverrides: { opencode2: override } } : null,
    embedCwd: true
  }).command
}

describe.skipIf(process.platform === 'win32')('OpenCode 2 resume command', () => {
  it('runs `opencode` when it is 2.x and `opencode2` is missing', async () => {
    await install('opencode', '2.6.7')
    expect(await resumeCommand()).toBe("cd '/repo' && opencode --standalone '--session' 'ses_1'")
    expect(await resumeCommand('/opt/oc2 --standalone')).toBe(
      "cd '/repo' && /opt/oc2 --standalone '--session' 'ses_1'"
    )
  })

  it.each(['1.18.32', '2.6.7'])('keeps an installed `opencode2` beside %s', async (version) => {
    await install('opencode', version)
    await install('opencode2', '2.6.7')
    expect(await resumeCommand()).toBe("cd '/repo' && opencode2 --standalone '--session' 'ses_1'")
  })

  it('never sends the session to OpenCode 1', async () => {
    await install('opencode', '1.18.32')
    expect(await resumeCommand()).toBe("cd '/repo' && opencode2 --standalone '--session' 'ses_1'")
  })
})
