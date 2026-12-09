import { expect, it } from 'vitest'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { isWslDistroStillUsedByProjects } from './wsl-distro-still-used'

function storeWith(paths: string[]): RuntimeStore {
  const repos = paths.map((path, index) => ({ id: `r${index}`, path }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only getRepos; no repo here has a project runtime.
  return { getRepos: () => repos } as unknown as RuntimeStore
}

it('is true while a local project lives in the distro, and false once the last one is removed', () => {
  expect(
    isWslDistroStillUsedByProjects(
      storeWith(['\\\\wsl.localhost\\orca-qa-f4\\home\\qa\\proj', 'C:\\work\\app']),
      'ORCA-QA-F4'
    )
  ).toBe(true)
  expect(isWslDistroStillUsedByProjects(storeWith(['C:\\work\\app']), 'orca-qa-f4')).toBe(false)
})
