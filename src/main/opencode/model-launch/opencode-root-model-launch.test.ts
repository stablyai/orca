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

  it('names no launch model when the command sets none', async () => {
    expect(await launchEnvFor("opencode '--standalone'")).toEqual({})
  })
})
