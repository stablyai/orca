import { describe, expect, it } from 'vitest'
import { copilotUnavailableModelRetryPlan } from './copilot-unavailable-model-retry'

const BASE_ARGS = ['--prompt', 'Write a commit message.', '--silent', '--stream', 'off']
const plan = (args: string[]) => ({
  binary: 'copilot',
  args,
  label: 'GitHub Copilot'
})
const failure = (stderr: string, stdout = '', exitCode: number | null = 1) => ({
  label: 'GitHub Copilot',
  exitCode,
  stdout,
  stderr
})

describe('copilotUnavailableModelRetryPlan', () => {
  it('strips --model and effort options when Copilot rejects the requested model', () => {
    const retry = copilotUnavailableModelRetryPlan(
      plan([...BASE_ARGS, '--model', 'gpt-5', '--effort', 'high', '--reasoning-effort', 'medium']),
      failure('Error: Model "gpt-5" from --model flag is not available.\n')
    )
    expect(retry?.args).toEqual(BASE_ARGS)
  })

  it('matches ANSI-styled stderr and ignores ANSI-only stdout', () => {
    const retry = copilotUnavailableModelRetryPlan(
      plan([...BASE_ARGS, '--model', 'gpt-5', '--effort', 'low']),
      failure(
        '\u001b[31mError: Model "gpt-5" from --model flag is not available.\u001b[0m\n',
        '\u001b[0m'
      )
    )
    expect(retry?.args).toEqual(BASE_ARGS)
  })

  it('does not retry when visible stdout was emitted, exit code is zero/null, or another model failed', () => {
    const withModel = plan([...BASE_ARGS, '--model', 'gpt-5'])
    const rejection = '\u001b[31mError: Model "gpt-5" from --model flag is not available.\u001b[0m'

    expect(
      copilotUnavailableModelRetryPlan(
        withModel,
        failure(rejection, '\u001b[32mpartial answer\u001b[0m')
      )
    ).toBeNull()
    expect(copilotUnavailableModelRetryPlan(withModel, failure(rejection, '', 0))).toBeNull()
    expect(copilotUnavailableModelRetryPlan(withModel, failure(rejection, '', null))).toBeNull()
    expect(
      copilotUnavailableModelRetryPlan(
        withModel,
        failure('\u001b[31mError: Model "gpt-4.1" from --model flag is not available.\u001b[0m')
      )
    ).toBeNull()
    expect(copilotUnavailableModelRetryPlan(plan(BASE_ARGS), failure(rejection))).toBeNull()
  })
})
