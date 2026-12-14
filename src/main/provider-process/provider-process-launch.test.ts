import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveProviderChildEnv } from './provider-process-launch'

describe('resolveProviderChildEnv', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('removes a differently cased inherited key on Windows', () => {
    expect(
      resolveProviderChildEnv(
        { envToDelete: ['ORCA_CHAT_TEMP_DIR'] },
        { orca_chat_temp_dir: '/other-chat/build', Path: 'C:\\bin' },
        'win32'
      )
    ).toEqual({ Path: 'C:\\bin' })
  })

  // zsh honors exported ARGV0, so agent tool shells ran host commands as `orca-ide` (#49649).
  it('keeps the AppImage runtime out of Linux provider children', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    const env = resolveProviderChildEnv(
      {
        env: {
          PATH: '/home/u/.config/orca/linux-orca-cli-shim:/tmp/.mount_orcaX/usr/bin:/usr/bin',
          ORCA_CLI_COMMAND: '/home/u/.config/orca/linux-orca-cli-shim/orca'
        }
      },
      {
        APPIMAGE: '/home/u/Orca.AppImage',
        APPDIR: '/tmp/.mount_orcaX',
        ARGV0: 'orca-ide',
        OWD: '/home/u',
        LD_LIBRARY_PATH: '/tmp/.mount_orcaX/usr/lib',
        PATH: '/usr/bin',
        HOME: '/home/u'
      }
    )

    expect(env).toEqual({
      PATH: '/home/u/.config/orca/linux-orca-cli-shim:/usr/bin',
      ORCA_CLI_COMMAND: '/home/u/.config/orca/linux-orca-cli-shim/orca',
      HOME: '/home/u'
    })
  })

  it('replaces differently-cased inherited Windows aliases', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const env = resolveProviderChildEnv(
      {
        env: {
          Path: 'C:\\Users\\u\\AppData\\Roaming\\Orca\\cli;C:\\Windows\\System32',
          AGY_CLI_DISABLE_AUTO_UPDATE: 'true'
        },
        envToDelete: ['ORCA_PANE_KEY', 'agy_cli_disable_auto_update']
      },
      {
        PATH: 'C:\\minimal\\bin',
        SYSTEMROOT: 'C:\\Windows',
        orca_pane_key: 'stale',
        agy_cli_disable_auto_update: 'false'
      }
    )

    expect(env).toEqual({
      Path: 'C:\\Users\\u\\AppData\\Roaming\\Orca\\cli;C:\\Windows\\System32',
      SYSTEMROOT: 'C:\\Windows',
      AGY_CLI_DISABLE_AUTO_UPDATE: 'true'
    })
  })
})
