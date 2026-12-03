import { describe, expect, it } from 'vitest'
import {
  agentSessionFailureFact,
  providerDiagnostic,
  UNNAMED_MODEL_DETAIL
} from '../../shared/agent-session/failures/agent-session-failure'
import { botRunModelFailure } from './bot-run-model-failure'

const modelUnavailable = (model?: string, agentUpdate?: string) =>
  agentSessionFailureFact('modelUnavailable', {
    detail: model ? providerDiagnostic(model, 'log') : undefined,
    agentUpdate
  })
const NEW = { runsIn: 'new' } as const
const failed = { outcome: 'failure', message: '' } as const

describe('botRunModelFailure', () => {
  it('codes a new-conversation turn that failed on its model, naming the model', () => {
    expect(botRunModelFailure(NEW, { ...failed, failure: modelUnavailable('model-x') })).toEqual({
      errorCode: 'agentModelUnavailable',
      errorParams: { model: 'model-x' }
    })
  })

  it('records no model when the agent named none or the name is not a model id', () => {
    for (const model of [
      undefined,
      UNNAMED_MODEL_DETAIL,
      'model\u202ex',
      '\u001b[31mmodel-x',
      '[redacted-path]',
      'm'.repeat(129)
    ]) {
      expect(botRunModelFailure(NEW, { ...failed, failure: modelUnavailable(model) })).toEqual({
        errorCode: 'agentModelUnavailable'
      })
    }
  })

  it('rejects raw padded model detail at the writer', () => {
    const failure = {
      kind: 'modelUnavailable',
      detail: { text: ' model-x ', audience: 'log' }
    } as const
    expect(botRunModelFailure(NEW, { ...failed, failure })).toEqual({
      errorCode: 'agentModelUnavailable'
    })
  })

  // OMP reads any unexpected /model reply as modelUnavailable, so a refusal is not proof.
  it('leaves a refused prompt with its stored error', () => {
    expect(botRunModelFailure(NEW, { ...failed, refusal: modelUnavailable('model-x') })).toEqual({})
  })

  it('leaves runs Edit does not fix with their stored error', () => {
    const failure = modelUnavailable('model-x')
    expect(botRunModelFailure({ runsIn: 'chat' }, { ...failed, failure })).toEqual({})
    expect(
      botRunModelFailure(NEW, { ...failed, failure: modelUnavailable('model-x', '2.1.0') })
    ).toEqual({})
  })

  it('adds nothing for any other failure', () => {
    const failure = agentSessionFailureFact('notSignedIn')
    expect(botRunModelFailure(NEW, { ...failed, failure })).toEqual({})
    expect(botRunModelFailure(NEW, failed)).toEqual({})
  })
})
