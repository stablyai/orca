import { expect, it } from 'vitest'
import { traeCliHomesForSessionFile } from './trae-cli-home'

it('records the guest Linux home for a WSL-discovered session', () => {
  expect(
    traeCliHomesForSessionFile(
      '\\\\wsl.localhost\\Ubuntu\\home\\user\\.trae\\cli\\sessions\\session.jsonl'
    )
  ).toEqual({
    hostHome: '\\\\wsl.localhost\\Ubuntu\\home\\user\\.trae\\cli',
    accountHomePath: '/home/user/.trae/cli',
    hostSessionsRoot: '\\\\wsl.localhost\\Ubuntu\\home\\user\\.trae\\cli\\sessions'
  })
})

it('finds the enclosing sessions store for nested WSL sessions', () => {
  expect(
    traeCliHomesForSessionFile(
      '\\\\wsl.localhost\\Ubuntu\\home\\user\\.trae\\cli\\sessions\\2026\\12\\02\\session.jsonl'
    )
  ).toEqual({
    hostHome: '\\\\wsl.localhost\\Ubuntu\\home\\user\\.trae\\cli',
    accountHomePath: '/home/user/.trae/cli',
    hostSessionsRoot: '\\\\wsl.localhost\\Ubuntu\\home\\user\\.trae\\cli\\sessions'
  })
})

it('keeps WSL provenance for guest roots under /mnt', () => {
  expect(
    traeCliHomesForSessionFile(
      '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\trae-home\\sessions\\session.jsonl'
    )
  ).toEqual({
    hostHome: '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\trae-home',
    accountHomePath: '/mnt/c/trae-home',
    hostSessionsRoot: '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\trae-home\\sessions'
  })
})

it('derives a custom host home from the session root', () => {
  expect(traeCliHomesForSessionFile('/opt/trae-cli/sessions/session.jsonl')).toEqual({
    hostHome: '/opt/trae-cli',
    accountHomePath: '/opt/trae-cli',
    hostSessionsRoot: '/opt/trae-cli/sessions'
  })
})

it('finds the enclosing sessions store for nested host sessions', () => {
  expect(traeCliHomesForSessionFile('/opt/trae-cli/sessions/2026/12/02/session.jsonl')).toEqual({
    hostHome: '/opt/trae-cli',
    accountHomePath: '/opt/trae-cli',
    hostSessionsRoot: '/opt/trae-cli/sessions'
  })
})

it('falls back to the configured home when no sessions directory encloses the file', () => {
  const homes = traeCliHomesForSessionFile('/tmp/trae-session.jsonl')
  expect(homes.hostHome).toBe(homes.accountHomePath)
  expect(homes.hostSessionsRoot).toBe('/tmp')
})
