import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, expect, it, vi } from 'vitest'
import { codexProfileLaunchFingerprint } from '../../../codex/structured/launch/codex-profile-thread-config'
import { AiVaultChatForkSourceSchema } from '../../../../shared/ai-vault/contracts/ai-vault-chat-fork-contract'
import { buildAiVaultForkStartup } from '../../../../shared/ai-vault/resume/ai-vault-resume-startup'
import { CODEX_PROFILE_LAUNCH_FINGERPRINT_ENV } from './codex-profile-fork-check'
import { codexProfileLaunchEnv } from './codex-profile-launch-check'

it.each(['pinned', 'system'])(
  'rejects profile and inherited settings edits after preparing a terminal fork into the %s home',
  async (route) => {
    const root = await mkdtemp(join(tmpdir(), 'codex-profile-fork-'))
    try {
      const sourceHome = join(root, 'chat')
      const home = join(root, '.codex')
      const codexHome = route === 'pinned' ? home : null
      vi.stubEnv('HOME', root)
      vi.stubEnv('USERPROFILE', root)
      vi.stubEnv('CODEX_HOME', sourceHome)
      await mkdir(sourceHome)
      await mkdir(home)
      const file = join(home, 'work.config.toml')
      await writeFile(join(sourceHome, 'work.config.toml'), 'model="same"')
      await writeFile(file, 'model="same"')
      const profileFingerprint = await codexProfileLaunchFingerprint(home, 'work', sourceHome)
      const session = AiVaultChatForkSourceSchema.parse({
        agent: 'codex',
        sourceAgent: 'codex',
        sessionId: '4adb59bf-5a3f-4d40-b8a7-bd16a655bde9',
        filePath: join(home, 'rollout.jsonl'),
        cwd: root,
        codexHome,
        profile: 'work',
        profileFingerprint,
        executionHostPlatform: process.platform
      })
      const shell = process.platform === 'win32' ? 'powershell' : undefined
      const startup = buildAiVaultForkStartup({
        session,
        host: { platform: process.platform, codexHome, liveShell: shell },
        settings: undefined
      })
      assert(startup)
      const check = () =>
        codexProfileLaunchEnv(
          {
            envToDelete: startup.envToDelete,
            launchAgent: 'codex',
            preAdopted: false,
            agentRunsOnThisHost: true,
            codexSelectionTarget: { runtime: 'host' },
            shellOverride: shell,
            cwd: startup.cwd,
            deps: {}
          },
          startup.command,
          null,
          startup.env
        )
      const env = await check()
      expect(env).toBeDefined()
      expect(env).not.toHaveProperty(CODEX_PROFILE_LAUNCH_FINGERPRINT_ENV)
      expect(startup.launchConfig?.agentEnv).not.toHaveProperty(
        CODEX_PROFILE_LAUNCH_FINGERPRINT_ENV
      )
      await writeFile(file, 'model="different"')
      await expect(check()).rejects.toThrow('could not verify the prepared Codex profile settings')
      await writeFile(file, 'model="same"')
      await writeFile(join(home, 'config.toml'), 'model_provider="different"')
      await expect(check()).rejects.toThrow('could not verify the prepared Codex profile settings')
    } finally {
      vi.unstubAllEnvs()
      await rm(root, { recursive: true, force: true })
    }
  }
)
