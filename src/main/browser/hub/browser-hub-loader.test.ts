import { expect, it, vi } from 'vitest'

vi.mock('./browser-hub', () => ({}))

it('cancels a load waiting for its profile when quit starts', async () => {
  vi.resetModules()
  const loader = await import('./browser-hub-loader')
  const pending = loader.loadBrowserHub()
  loader.closeBrowserHubLoader()
  loader.configureBrowserHubStartup({
    orcaProfileId: 'test',
    start: async () => {
      throw new Error('started after quit')
    }
  })
  await expect(pending).rejects.toThrow('browser_hub_closed')
})

it('drains a shared startup without publishing it once quit has started', async () => {
  vi.resetModules()
  const loader = await import('./browser-hub-loader')
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  loader.configureBrowserHubStartup({
    orcaProfileId: 'test',
    start: () => {
      started.resolve()
      return finish.promise
    }
  })
  const pending = loader.loadBrowserHub()
  expect(loader.loadBrowserHub()).toBe(pending)
  await started.promise
  const draining = loader.closeBrowserHubLoader()
  expect(draining).not.toBeNull()
  finish.resolve()
  await expect(pending).rejects.toThrow('browser_hub_closed')
  await draining
  expect(loader.getLoadedBrowserHub()).toBeNull()
  await expect(loader.loadBrowserHub()).rejects.toThrow('browser_hub_closed')
})
