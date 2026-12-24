import { expect, it } from 'vitest'
import { createAiVaultResumePicker } from './ai-vault-resume-pick'

it('opens the first pick as soon as its host answers without another selection', async () => {
  const pick = createAiVaultResumePicker()
  const catalog = Promise.withResolvers<void>()
  const opened: string[] = []
  pick(
    (phase) => {
      if (phase === 'initial') {
        return { waitingForHost: catalog.promise }
      }
      opened.push('saved Pi session')
      return Promise.resolve()
    },
    () => {
      opened.push('preview')
    }
  )
  expect(opened).toEqual([])
  catalog.resolve()
  await catalog.promise
  expect(opened).toEqual(['saved Pi session'])
})

it('uses the last history pick when the host answers and opens it only once', async () => {
  const pick = createAiVaultResumePicker()
  const catalog = Promise.withResolvers<void>()
  const opening = Promise.withResolvers<void>()
  const opened: string[] = []
  const preview = (): never => {
    throw new Error('Both histories are resumable')
  }
  pick((phase) => {
    if (phase === 'initial') {
      return { waitingForHost: catalog.promise }
    }
    opened.push('first')
    return opening.promise
  }, preview)
  pick((phase) => {
    if (phase === 'initial') {
      return { waitingForHost: catalog.promise }
    }
    expect(phase).toBe('host-answered')
    opened.push('second')
    return opening.promise
  }, preview)
  catalog.resolve()
  await catalog.promise
  pick(() => {
    opened.push('duplicate')
    return opening.promise
  }, preview)
  expect(opened).toEqual(['second'])
  opening.resolve()
})
