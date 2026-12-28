import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'

/** Runs git without throwing or hanging; only an explicit `fetch` may use the network. */
function git(cwd, args, input) {
  return spawnSync('git', args, {
    cwd,
    input,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_NO_LAZY_FETCH: '1',
      GIT_HTTP_LOW_SPEED_LIMIT: '1000',
      GIT_HTTP_LOW_SPEED_TIME: '30'
    },
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'inherit'],
    timeout: 120_000,
    windowsHide: true
  })
}

/** Whether `file` held exactly `text` at or before the base; null when the history cannot tell. */
function wasInFileBefore(repository, comparisonBase, { file, text }) {
  const args = ['log', '-1', '--format=%h', `-S${text}`, comparisonBase, '--', file]
  const { status, stdout } = git(repository, args)
  if (status === 0 && stdout.trim() !== '') {
    return true
  }
  const shallow = git(repository, ['rev-parse', '--is-shallow-repository']).stdout?.trim()
  return status === 0 && shallow === 'false' ? false : null
}

/** Whether a finding only puts back what its files held before: true, false, or null when unknown. */
function isRevert(repository, comparisonBase, { restores }) {
  const answers = restores.map((restored) => wasInFileBefore(repository, comparisonBase, restored))
  if (answers.includes(false)) {
    return false
  }
  return answers.includes(null) ? null : true
}

/** Fetches every version of `files` up to the base. `--unshallow` often takes GitHub over 30 s to start. */
function fetchFileHistory(root, repository, comparisonBase, files) {
  const fetchObjects = (args, input) =>
    git(repository, ['fetch', '--quiet', '--no-tags', ...args], input)
  const url = git(root, ['remote', 'get-url', 'origin']).stdout?.trim() ?? ''
  git(repository, ['init', '--quiet', '--bare'])
  git(repository, ['remote', 'add', 'origin', url])
  if (fetchObjects(['--filter=blob:none', 'origin', comparisonBase]).status !== 0) {
    return
  }
  const listing = ['rev-list', '--objects', '--missing=print', comparisonBase, '--', ...files]
  // One batch: git would otherwise fetch the versions one by one.
  const missing = git(repository, listing).stdout?.match(/(?<=^\?)[0-9a-f]+/gm)
  if (missing) {
    fetchObjects(['--no-filter', '--stdin', 'origin'], missing.join('\n'))
  }
}

/**
 * Drops findings that only undo an earlier change. Each names the texts it `restores`; `isRevert` on the rest
 * is null when history cannot tell. `mayFetch` completes a shallow clone's history in a scratch repository.
 */
export function dropReverts(root, comparisonBase, findings, { mayFetch }) {
  const judge = (repository, candidates) =>
    candidates
      .map((finding) => ({ ...finding, isRevert: isRevert(repository, comparisonBase, finding) }))
      .filter((finding) => finding.isRevert !== true)
  const kept = judge(root, findings)
  if (!mayFetch || kept.every((finding) => finding.isRevert === false)) {
    return kept
  }
  const scratch = mkdtempSync(path.join(tmpdir(), 'orca-file-history-'))
  try {
    const files = kept.flatMap(({ restores }) => restores.map(({ file }) => file))
    fetchFileHistory(root, scratch, comparisonBase, [...new Set(files)])
    return judge(scratch, kept)
  } finally {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 10 })
  }
}
