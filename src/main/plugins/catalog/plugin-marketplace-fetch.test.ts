import { expect, it } from 'vitest'
import { parsePluginGitSingleRefCommit } from '../installation/plugin-git-ref-resolution'

it('parses ls-remote commits for branches, peeled tags, full refs, and rejects ambiguity', () => {
  const branchSha = 'a'.repeat(40)
  const tagObjectSha = 'b'.repeat(40)
  const peeledSha = 'c'.repeat(40)

  expect(parsePluginGitSingleRefCommit(`${branchSha}\trefs/heads/main\n`, 'main')).toBe(branchSha)
  expect(
    parsePluginGitSingleRefCommit(
      `${tagObjectSha}\trefs/tags/v1.0.0\n${peeledSha}\trefs/tags/v1.0.0^{}\n`,
      'v1.0.0'
    )
  ).toBe(peeledSha)
  expect(
    parsePluginGitSingleRefCommit(
      `${tagObjectSha}\trefs/tags/v1.0.0\n${peeledSha}\trefs/tags/v1.0.0^{}\n`,
      'refs/tags/v1.0.0'
    )
  ).toBe(peeledSha)
  expect(
    parsePluginGitSingleRefCommit(`${branchSha}\trefs/heads/v1\n${peeledSha}\trefs/tags/v1\n`, 'v1')
  ).toBeNull()
  expect(parsePluginGitSingleRefCommit(`${branchSha}\tHEAD\n`, '')).toBe(branchSha)
})
