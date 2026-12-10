import { expect, it, vi } from 'vitest'
import type * as PluginGitRepository from '../installation/plugin-git-repository'

const git = vi.hoisted(() => ({
  supports: vi.fn(async () => true),
  https: vi.fn(async (url: string) => url.startsWith('https:'))
}))
vi.mock('../installation/plugin-git-repository', async (importOriginal) => ({
  ...(await importOriginal<typeof PluginGitRepository>()),
  gitSupportsBlobFetch: git.supports,
  pluginGitUrlResolvesToHttps: git.https
}))

const { pluginGitFetchesBlobsOnDemand } = await import('./plugin-catalog-fetch-round')

it('checks each catalog URL with Git once per session', async () => {
  const url = 'https://git.example.com/acme/catalog.git'
  expect(await pluginGitFetchesBlobsOnDemand(url)).toBe(true)
  expect(await pluginGitFetchesBlobsOnDemand(url)).toBe(true)
  expect(await pluginGitFetchesBlobsOnDemand('git@git.example.com:acme/catalog.git')).toBe(false)
  expect(git.https).toHaveBeenCalledTimes(2)
})
