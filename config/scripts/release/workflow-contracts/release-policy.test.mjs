import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import { enforceReleasePolicy } from './release-policy.mjs'

const REPO_ROOT = resolve(import.meta.dirname, '../../../..')

async function deletedOnPublish(tag, login) {
  const deleted = []
  const github = {
    paginate: async () => [],
    rest: {
      repos: {
        updateRelease: async () => {},
        deleteRelease: async () => deleted.push('release')
      },
      git: { deleteRef: async ({ ref }) => deleted.push(ref) }
    }
  }
  await enforceReleasePolicy({
    github,
    core: { warning() {} },
    context: {
      repo: { owner: 'stablyai', repo: 'orca' },
      payload: {
        action: 'published',
        release: { id: 1, tag_name: tag, prerelease: true, author: { login } }
      }
    }
  })
  return deleted
}

it('keeps only the two WSL hosts policy releases, and only from the workflow', async () => {
  const bot = 'github-actions[bot]'
  for (const tag of ['wsl-hosts-policy-stable', 'wsl-hosts-policy-next']) {
    expect(await deletedOnPublish(tag, bot)).toEqual([])
    expect(await deletedOnPublish(tag, 'a-person')).toEqual(['release', `tags/${tag}`])
  }
  for (const tag of ['wsl-hosts-policy', 'wsl-hosts-policy-stable-2', 'x-wsl-hosts-policy-next']) {
    expect(await deletedOnPublish(tag, bot)).toEqual(['release', `tags/${tag}`])
  }
})

it('inherits secrets when release-cut calls release-mirror-r2 while keeping linux-signing main-only', () => {
  const releaseCut = parseYaml(
    readFileSync(resolve(REPO_ROOT, '.github/workflows/release-cut.yml'), 'utf8')
  )
  const releaseMirror = parseYaml(
    readFileSync(resolve(REPO_ROOT, '.github/workflows/release-mirror-r2.yml'), 'utf8')
  )

  const callJob = releaseCut.jobs['release-mirror-r2']
  expect(callJob.uses).toBe('./.github/workflows/release-mirror-r2.yml')
  expect(callJob.secrets).toBe('inherit')

  const publishJob = releaseMirror.jobs['publish-linux-repos']
  expect(publishJob.environment).toBe('linux-signing')
  expect(publishJob.if).toContain("github.repository == 'stablyai/orca'")
  expect(publishJob.if).toContain("github.ref == 'refs/heads/main'")

  const mirrorJob = releaseMirror.jobs.mirror
  expect(mirrorJob.environment).toBeUndefined()
  expect(JSON.stringify(mirrorJob)).not.toContain('LINUX_REPO_GPG_PRIVATE_KEY')
  expect(JSON.stringify(mirrorJob)).not.toContain('LINUX_REPO_GPG_PASSPHRASE')
})
