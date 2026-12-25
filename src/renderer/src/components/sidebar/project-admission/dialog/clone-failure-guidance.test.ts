import { describe, expect, it, vi } from 'vitest'
import { getGitCloneFailureMessage } from '../../../../../../shared/git/remotes/git-clone-failure-message'
import { localizeCloneFailureGuidance } from './clone-failure-guidance'

vi.mock('@/i18n/i18n', () => ({
  translate: (key: string) => `[${key}]`
}))

const keyed = (key: string, _fallback: string, options?: { path: string }): string =>
  options ? `[${key}|${options.path}]` : `[${key}]`

describe('localizeCloneFailureGuidance', () => {
  it.each([
    ['without a target path', null, '[repoClone.guidance.destinationNotEmpty]'],
    [
      'with regex-special characters and spaces in the path',
      'C:\\Users\\dev\\My Projects (copy)\\[a+b]*?.$^{x}|y',
      '[repoClone.guidance.destinationNotEmptyAtPath|C:\\Users\\dev\\My Projects (copy)\\[a+b]*?.$^{x}|y]'
    ]
  ])('localizes the destination-exists message %s', (_label, clonePath, expected) => {
    // Without a clone path, a line with no reported path is the only way to get the path-less message.
    const shared = getGitCloneFailureMessage(
      clonePath === null
        ? 'fatal: repository exists'
        : "fatal: destination path 'orca' already exists and is not an empty directory.",
      { clonePath }
    )
    const message = `Clone failed: ${shared}`

    expect(localizeCloneFailureGuidance(message, keyed)).toBe(`Clone failed: ${expected}`)
  })

  it('localizes the destination-exists message inside an IPC-wrapped error', () => {
    const message = `Error invoking remote method 'repos:clone': Error: Clone failed: ${getGitCloneFailureMessage(
      "fatal: destination path 'orca' already exists and is not an empty directory.",
      { clonePath: '/srv/orca' }
    )}`

    expect(localizeCloneFailureGuidance(message, keyed)).toBe(
      "Error invoking remote method 'repos:clone': Error: Clone failed: [repoClone.guidance.destinationNotEmptyAtPath|/srv/orca]"
    )
  })

  it('leaves text that only resembles the destination-exists message untouched', () => {
    const message =
      'Clone failed: Destination already exists and is not empty, so nothing was cloned.'

    expect(localizeCloneFailureGuidance(message, keyed)).toBe(message)
  })
})
