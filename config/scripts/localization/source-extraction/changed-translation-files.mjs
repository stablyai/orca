import { spawnSync } from 'node:child_process'
import { findBaseRef } from '../../git/pr-diff-base/git-pull-request-diff-base.mjs'
import { affectsLocalizationExtraction } from '../extraction-policy/localization-extraction-change-scope.mjs'

function git(root, args, input = undefined) {
  const result = spawnSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    input,
    maxBuffer: 256 * 1024 * 1024,
    windowsHide: true
  })
  // `git grep` exits 1 when nothing matches; a killed git has no status.
  if (result.error || ![0, 1].includes(result.status)) {
    throw result.error ?? new Error(`git ${args[0]} failed: ${result.stderr || result.signal}`)
  }
  return result.stdout
}

const fields = (text) => text.split('\0').filter(Boolean)

/** Source files containing any of `texts`, untracked ones included. */
export function findFilesNaming(root, texts, paths = ['src']) {
  if (texts.length === 0) {
    return []
  }
  // git refuses --untracked when a user's config sets submodule.recurse.
  const scope = ['--untracked', '--no-recurse-submodules']
  const args = ['grep', '--no-color', '-l', '-z', '-F', ...scope, '-f', '-', '--', ...paths]
  return fields(git(root, args, `${texts.join('\n')}\n`))
}

/**
 * The branch's changed source files and the English catalog it started from, or null when the change
 * can also move what unchanged files extract.
 */
export function readTranslationChange(root, englishPath) {
  const ref = findBaseRef(root, undefined)
  const base = ref && git(root, ['merge-base', ref, 'HEAD']).trim()
  if (!base) {
    return null
  }
  const files = [
    ...fields(git(root, ['diff', '--name-only', '--no-renames', '-z', base, '--'])),
    ...fields(git(root, ['ls-files', '--others', '--exclude-standard', '-z']))
  ]
  if (files.some((file) => !file.startsWith('src/') && affectsLocalizationExtraction([file]))) {
    return null
  }
  return { files, english: JSON.parse(git(root, ['show', `${base}:${englishPath}`])) }
}
