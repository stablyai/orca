import { execFileSync } from 'node:child_process'
import { rm } from 'node:fs/promises'
import { expect, it, onTestFinished } from 'vitest'
import { createPartialCloneFixture } from '../../../git/objects/partial-clone.test-fixture'
import { getPRConflictSummary, setPRConflictSummaryRemoteFetches } from './conflict-summary'

it("compares a fork's PR with the base branch of the PR's own repository", async () => {
  const { root, server, mergeBase, baseOid, headOid } = await createPartialCloneFixture()
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: server })
  git('remote', 'add', 'origin', 'https://github.com/contributor/app.git')
  git('remote', 'add', 'project', 'https://github.com/acme/app.git')
  git('update-ref', 'refs/remotes/origin/main', mergeBase)
  git('update-ref', 'refs/remotes/project/main', baseOid)
  setPRConflictSummaryRemoteFetches({
    refreshRemoteTrackingBaseForPreview: async () => ({ ok: true })
  })

  const summary = await getPRConflictSummary(
    server,
    'main',
    baseOid,
    headOid,
    {},
    { owner: 'acme', repo: 'app', host: 'github.com' }
  )

  expect(summary).toMatchObject({ baseRemote: 'project', commitsBehind: 1, files: ['f.txt'] })
})
