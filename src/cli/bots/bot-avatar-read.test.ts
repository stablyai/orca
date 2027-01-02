import { afterEach, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { BOT_AVATAR_READ_HANDLERS } from './bot-avatar-read'

afterEach(() => {
  vi.unstubAllEnvs()
})

it('refuses an SSH-forwarded avatar export before fetching a picture on the bridge host', async () => {
  vi.stubEnv('ORCA_CLI_CWD', '/remote/project')
  vi.stubEnv('ORCA_CLI_WSL_DISTRO', '')
  const client = new RuntimeClient(process.cwd())
  vi.spyOn(client, 'call').mockRejectedValue(new Error('Unexpected request from the bridge'))

  await expect(
    BOT_AVATAR_READ_HANDLERS['bot avatar read']!({
      client,
      cwd: '/remote/project',
      flags: new Map([
        ['bot', 'Notes'],
        ['out', 'avatar.png']
      ]),
      json: true
    })
  ).rejects.toMatchObject({ code: 'invalid_environment' })
})
