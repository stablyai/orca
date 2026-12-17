import { describe, expect, it } from 'vitest'
import { applyOpenCodeRootModelOverlay } from './opencode-root-model-launch'

async function launchEnvFor(command: string): Promise<Record<string, string>> {
  const launchEnv: Record<string, string> = {}
  await applyOpenCodeRootModelOverlay({
    command,
    shell: 'posix',
    version: '2.5.1',
    launchEnv,
    probeEnv: {},
    envToDelete: []
  })
  return launchEnv
}

describe('applyOpenCodeRootModelOverlay', () => {
  it('names the model it moved into the config overlay for the TUI to wait on', async () => {
    const launchEnv = await launchEnvFor(
      "opencode '--model' 'opencode-go/deepseek-v4.1-flash#high'"
    )

    expect(launchEnv.ORCA_OPENCODE_LAUNCH_MODEL).toBe('opencode-go/deepseek-v4.1-flash#high')
  })

  it.each([["'--continue=false'"], ["'-c=false'"]])(
    'names the model for the TUI to wait on when %s starts a new session',
    async (fresh) => {
      const launchEnv = await launchEnvFor(
        `opencode '--model' 'opencode-go/deepseek-v4.1-flash' ${fresh}`
      )

      expect(launchEnv).toEqual({
        OPENCODE_CONFIG_CONTENT: '{"model":"opencode-go/deepseek-v4.1-flash"}',
        ORCA_OPENCODE_LAUNCH_MODEL: 'opencode-go/deepseek-v4.1-flash'
      })
    }
  )

  it.each([
    ["'--session' 'ses_existing'"],
    ["'-s' 'ses_existing'"],
    ["'--session=ses_existing'"],
    ["'-s=ses_existing'"],
    ["'--continue'"],
    ["'-c'"],
    ["'--continue=true'"],
    ["'-c=true'"]
  ])(
    'moves the model into the config overlay but names none for the TUI when resuming with %s',
    async (resume) => {
      const launchEnv = await launchEnvFor(
        `opencode '--model' 'opencode-go/deepseek-v4.1-flash' ${resume}`
      )

      expect(launchEnv).toEqual({
        OPENCODE_CONFIG_CONTENT: '{"model":"opencode-go/deepseek-v4.1-flash"}'
      })
    }
  )
})
