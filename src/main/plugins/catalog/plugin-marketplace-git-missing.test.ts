import { expect, it, vi } from 'vitest'
import { readCatalogGitErrorCode } from '../../../shared/plugins/catalog/plugin-catalog-git-error'
import { isMissingCatalogGit, rethrowMissingCatalogGit } from './plugin-marketplace-git-missing'

it('distinguishes host Git lookup failures from missing working directories and other executables', () => {
  const spawnFailure = (binary: string) =>
    Object.assign(new Error(`spawn ${binary} ENOENT`), {
      code: 'ENOENT',
      syscall: `spawn ${binary}`
    })
  expect(isMissingCatalogGit(spawnFailure('git'))).toBe(true)
  expect(isMissingCatalogGit(spawnFailure('C:\\Windows\\System32\\git'))).toBe(true)
  expect(isMissingCatalogGit(spawnFailure('wsl.exe'))).toBe(false)
  const missingFolder = Object.assign(
    new Error('Repository folder not found: /gone'),
    spawnFailure('git')
  )
  expect(isMissingCatalogGit(missingFolder)).toBe(false)
})

it('keeps the catalog Git code readable after Electron flattens the rejection to its message', () => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const cause = Object.assign(new Error('spawn git ENOENT'), {
    code: 'ENOENT',
    syscall: 'spawn git'
  })
  let thrown: unknown
  try {
    rethrowMissingCatalogGit(cause)
  } catch (error) {
    thrown = error
  }
  const code = readCatalogGitErrorCode(thrown)
  expect(code).toMatch(/^plugin_catalog_(windows_)?git_missing$/)
  const message = thrown instanceof Error ? thrown.message : ''
  const ipcRejection = new Error(
    `Error invoking remote method 'plugins:refreshMarketplaces': Error: ${message}`
  )
  expect(readCatalogGitErrorCode(ipcRejection)).toBe(code)
  expect(readCatalogGitErrorCode(message)).toBe(code)
  expect(readCatalogGitErrorCode('fatal: repository not found')).toBeNull()
})
