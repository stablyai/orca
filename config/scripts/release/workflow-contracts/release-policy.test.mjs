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

it('passes Linux repo signing secrets explicitly from release-cut to linux-signing publish step only', () => {
  const releaseCut = parseYaml(
    readFileSync(resolve(REPO_ROOT, '.github/workflows/release-cut.yml'), 'utf8')
  )
  const releaseMirror = parseYaml(
    readFileSync(resolve(REPO_ROOT, '.github/workflows/release-mirror-r2.yml'), 'utf8')
  )

  const signingSecrets = ['LINUX_REPO_GPG_PRIVATE_KEY', 'LINUX_REPO_GPG_PASSPHRASE']

  const callJob = releaseCut.jobs['release-mirror-r2']
  expect(callJob.uses).toBe('./.github/workflows/release-mirror-r2.yml')

  const workflowCallSecrets = releaseMirror.on.workflow_call.secrets
  const publishJob = releaseMirror.jobs['publish-linux-repos']
  expect(publishJob.environment).toBe('linux-signing')

  const publishStep = publishJob.steps.find(
    (step) => typeof step.run === 'string' && step.run.includes('publish-linux-repos-r2.sh')
  )
  expect(publishStep).toBeDefined()

  const mirrorJob = releaseMirror.jobs.mirror
  expect(mirrorJob.environment).toBeUndefined()
  const mirrorJobText = JSON.stringify(mirrorJob)

  for (const name of signingSecrets) {
    const ref = `\${{ secrets.${name} }}`
    expect(callJob.secrets?.[name]).toBe(ref)
    expect(workflowCallSecrets?.[name]?.required).toBe(false)
    expect(publishStep.env?.[name]).toBe(ref)
    expect(mirrorJobText).not.toContain(name)
  }
})
