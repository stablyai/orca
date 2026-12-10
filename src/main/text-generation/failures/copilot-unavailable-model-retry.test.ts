import { describe, expect, it } from 'vitest'
import { copilotUnavailableModelRetryPlan } from './copilot-unavailable-model-retry'

const plan = (model: string) => ({
  binary: 'copilot',
  args: [
    '--prompt',
    'Name it.',
    '--silent',
    '--model',
    model,
    '--effort',
    'high',
    '--allow-all-paths'
  ],
  label: 'GitHub Copilot',
  stdinPayload: null
})
const rejected = (stderr: string) => ({ label: 'GitHub Copilot', exitCode: 1, stdout: '', stderr })

describe('copilotUnavailableModelRetryPlan', () => {
  // Verbatim Copilot CLI stderr: both 1.0.121 wordings, the legacy 1.0.105 wording, and CRLF.
  it.each([
    ['gpt-5.4', '\nExecution failed: Model "gpt-5.4" is not available.\n'],
    ['gpt-4.1', 'Error: Model "gpt-4.1" is not available.\n'],
    ['gpt-4.1', 'Error: Model "gpt-4.1" from --model flag is not available.\n'],
    ['gpt-4.1', 'Error: Model "gpt-4.1" is not available.\r\n']
  ])('retries %s on Copilot default model', (model, stderr) => {
    expect(copilotUnavailableModelRetryPlan(plan(model), rejected(stderr))?.args).toEqual([
      '--prompt',
      'Name it.',
      '--silent',
      '--allow-all-paths'
    ])
    expect(copilotUnavailableModelRetryPlan(plan('gpt-5.5'), rejected(stderr))).toBeNull()
  })
})
