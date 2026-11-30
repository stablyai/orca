import { describe, expect, it } from 'vitest'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../shared/agent-session/failures/agent-session-failure'
import { botRunModelFailure } from './bot-run-model-failure'

const modelUnavailable = (model?: string) =>
  agentSessionFailureFact('modelUnavailable', {
    detail: model ? providerDiagnostic(model, 'log') : undefined
  })

describe('botRunModelFailure', () => {
  it('codes a turn that failed on its model, naming the model', () => {
    expect(
      botRunModelFailure({
        outcome: 'failure',
        message: '',
        failure: modelUnavailable('model-x')
      })
    ).toEqual({
      errorCode: 'agentModelUnavailable',
      errorParams: { model: 'model-x' }
    })
  })

  it('codes a prompt the agent refused for its model', () => {
    expect(
      botRunModelFailure({
        outcome: 'failure',
        message: '',
        refusal: modelUnavailable('model-x')
      })
    ).toEqual({
      errorCode: 'agentModelUnavailable',
      errorParams: { model: 'model-x' }
    })
  })

  it('records no model when the agent named none', () => {
    for (const failure of [modelUnavailable(), modelUnavailable('this model')]) {
      expect(botRunModelFailure({ outcome: 'failure', message: '', failure })).toEqual({
        errorCode: 'agentModelUnavailable'
      })
    }
  })

  it('keeps one bounded line of the provider-derived name', () => {
    const coded = botRunModelFailure({
      outcome: 'failure',
      message: '',
      failure: modelUnavailable(`model-x\u0007${'y'.repeat(300)}`)
    })
    const model = coded.errorParams?.model
    expect(typeof model === 'string' && model.length <= 120 && !/\p{Cc}/u.test(model)).toBe(true)
  })

  it('adds nothing for any other failure', () => {
    expect(
      botRunModelFailure({
        outcome: 'failure',
        message: '',
        failure: agentSessionFailureFact('notSignedIn')
      })
    ).toEqual({})
    expect(botRunModelFailure({ outcome: 'failure', message: '' })).toEqual({})
  })
})
