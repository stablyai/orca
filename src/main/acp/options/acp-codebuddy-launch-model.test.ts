import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { CODEBUDDY_LAUNCH_SPEC as spec } from '../../codebuddy/codebuddy-acp-launch-spec'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { completeAcpHandshakeLink } from './acp-resume-cursor-sync'
import { AcpStructuredOptions } from './acp-structured-options'

function open(model: string, reported: string, listed: string[]) {
  const options = new AcpStructuredOptions(spec.dialect)
  const launch = {
    spec,
    launchModel: model,
    command: spec.command,
    prefixArgs: [],
    args: ['--acp', '--model', model],
    cwd: tmpdir(),
    env: {},
    envToDelete: [],
    fullAccess: false,
    resume: null
  }
  const response = {
    sessionId: 'chat',
    models: {
      currentModelId: reported,
      availableModels: listed.map((modelId) => ({ modelId, name: modelId }))
    }
  }
  options.adoptSession(response, 'new')
  const ready = completeAcpHandshakeLink(
    {
      launch,
      options,
      connection: new FakeAcpChild(launch, {}),
      acquire: { fence: 1, options: { model } },
      deps: {},
      signal: new AbortController().signal
    },
    { kind: 'new', sessionId: response.sessionId, response },
    null
  )
  return { options, ready }
}

it('does not accept a silent launch fallback as proof of the requested CodeBuddy model', async () => {
  const { ready, options } = open('fast-model', 'other', ['other'])
  await expect(ready).rejects.toMatchObject({ retry: 'never', fact: { kind: 'modelUnavailable' } })
  expect(options.appliedInput.has('model')).toBe(false)
})

it('accepts a short custom ID only when no exact native ID shadows it', async () => {
  const custom = 'custom-local:sample'
  const unique = open(custom, 'sample', [custom])
  await unique.ready
  expect(unique.options.appliedInput.get('model')).toBe(custom)
  await expect(open(custom, 'sample', [custom, 'sample']).ready).rejects.toMatchObject({
    fact: { kind: 'modelUnavailable' }
  })
})

it('matches a requested short ID to a unique custom model without accepting a different model', async () => {
  const custom = 'custom-local:sample'
  for (const reported of ['sample', custom]) {
    const { ready, options } = open('sample', reported, [custom])
    await ready
    expect(options.appliedInput.get('model')).toBe('sample')
    expect(options.currentModel()).toBe(custom)
  }
  await expect(open('sample', custom, ['sample', custom]).ready).rejects.toMatchObject({
    fact: { kind: 'modelUnavailable' }
  })
  await expect(open('sample', 'other', [custom, 'other']).ready).rejects.toMatchObject({
    fact: { kind: 'modelUnavailable' }
  })
})
