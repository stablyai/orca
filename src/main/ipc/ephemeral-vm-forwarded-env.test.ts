import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// The only channel registered here returns a summary.
const handlers = new Map<
  string,
  (_event: unknown, args?: unknown) => Promise<RecipeForwardedEnvSummary>
>()
const { listRuntimesMock, recipeContextMock } = vi.hoisted(() => ({
  listRuntimesMock: vi.fn(),
  recipeContextMock: vi.fn()
}))

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/orca-user-data' },
  ipcMain: {
    handle: (channel: string, handler: never) => handlers.set(channel, handler),
    removeHandler: vi.fn()
  }
}))
vi.mock('../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store', () => ({
  listEphemeralVmRuntimes: listRuntimesMock
}))
vi.mock('./ephemeral-vm/ephemeral-vm-recipe-context', () => ({
  getRuntimeRecipeContext: recipeContextMock
}))

import { registerRecipeForwardedEnvHandler } from './ephemeral-vm-forwarded-env'
import type { RecipeForwardedEnvSummary } from '../../shared/ephemeral-vm-recipe-forwarded-env'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler hands the store to the mocked recipe context only
const store = {} as never

async function summarize(args?: unknown): Promise<RecipeForwardedEnvSummary> {
  const handler = handlers.get('ephemeralVm:forwardedEnvSummary')
  if (!handler) {
    throw new Error('handler not registered')
  }
  return await handler({}, args)
}

beforeEach(() => {
  vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'aws-secret')
  vi.stubEnv('OPENAI_API_KEY', 'sk-openai')
  listRuntimesMock.mockReturnValue([
    { id: 'runtime-1', recipeId: 'aws', runtimeEnvironmentId: 'env-recipe' }
  ])
  recipeContextMock.mockReturnValue({ recipe: { id: 'aws', passEnv: ['AWS_*'] } })
  registerRecipeForwardedEnvHandler(store)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
  handlers.clear()
})

it("applies the recipe's own passEnv, looked up from the host's runtime", async () => {
  const summary = await summarize({ environmentId: 'env-recipe' })
  expect(recipeContextMock).toHaveBeenCalledWith(store, '/tmp/orca-user-data', 'runtime-1')
  expect(summary.narrowed).toBe(true)
  expect(summary.keyLike).toContain('AWS_SECRET_ACCESS_KEY')
  expect(summary.keyLike).not.toContain('OPENAI_API_KEY')
})

it('ignores a passEnv sent from the renderer', async () => {
  const summary = await summarize({ environmentId: 'env-recipe', passEnv: ['OPENAI_*'] })
  expect(summary.keyLike).toContain('AWS_SECRET_ACCESS_KEY')
  expect(summary.keyLike).not.toContain('OPENAI_API_KEY')

  const withoutHost = await summarize({ passEnv: ['AWS_*'] })
  expect(withoutHost.narrowed).toBe(false)
  expect(withoutHost.keyLike).toContain('OPENAI_API_KEY')
})

it('falls back to the whole env for an unknown host or an unresolvable recipe', async () => {
  const unknown = await summarize({ environmentId: 'env-missing' })
  expect(recipeContextMock).not.toHaveBeenCalled()
  expect(unknown.narrowed).toBe(false)
  expect(unknown.keyLike).toEqual(
    expect.arrayContaining(['AWS_SECRET_ACCESS_KEY', 'OPENAI_API_KEY'])
  )

  recipeContextMock.mockImplementation(() => {
    throw new Error('recipe not found')
  })
  const unresolved = await summarize({ environmentId: 'env-recipe' })
  expect(unresolved.narrowed).toBe(false)
  expect(unresolved.keyLike).toContain('OPENAI_API_KEY')
})

it('summarizes the whole env when the recipe sets no passEnv', async () => {
  recipeContextMock.mockReturnValue({ recipe: { id: 'aws' } })
  const summary = await summarize({ environmentId: 'env-recipe' })
  expect(summary.narrowed).toBe(false)
  expect(summary.keyLike).toEqual(
    expect.arrayContaining(['AWS_SECRET_ACCESS_KEY', 'OPENAI_API_KEY'])
  )
})
