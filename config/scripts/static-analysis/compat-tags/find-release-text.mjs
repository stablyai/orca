import { spawnSync } from 'node:child_process'
import { isAbsolute, relative, sep } from 'node:path'

function git(args, input) {
  const result = spawnSync('git', ['--no-lazy-fetch', ...args], {
    input,
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024
  })
  if (result.error) {
    if (result.error.code === 'ENOBUFS') {
      throw new Error('Too many matches. Narrow the path or use more specific text.')
    }
    throw result.error
  }
  const stderr = result.stderr.toString()
  if (result.status === 1 && args[0] === 'grep' && !stderr) {
    return ''
  }
  if (result.status !== 0 || /^(?:error|fatal):/m.test(stderr)) {
    throw new Error(stderr || 'Git did not finish the release search.')
  }
  // Lossy decoding could turn a bad byte into a match for the replacement character.
  return new TextDecoder('utf-8', { fatal: true }).decode(result.stdout)
}

function findReleaseText(series, path, terms) {
  const scope = relative(process.cwd(), path).replaceAll(sep, '/')
  if (isAbsolute(path) || scope === '..' || scope.startsWith('../') || isAbsolute(scope)) {
    throw new Error('Expected a path relative to the repository root.')
  }
  const pathspec = scope ? [`:(top,literal)${scope}`] : []
  const tags = git(['for-each-ref', '--format=%(refname:strip=2)', `refs/tags/${series}.*`])
    .trim()
    .split('\n')
    .filter((tag) => /^v\d+\.\d+\.(?:0|[1-9]\d*)$/.test(tag))
    .sort((a, b) => Number(a.split('.')[2]) - Number(b.split('.')[2]))
  if (!tags.length) {
    throw new Error(`No stable ${series} tags found locally.`)
  }
  console.error(
    `Searching ${tags.length} local tags from ${tags[0]} to ${tags.at(-1)} for literal text.`
  )
  if (tags.some((tag, index) => tag !== `${series}.${index}`)) {
    console.error('There are gaps in the local tag numbers. An earlier match may be missing.')
  }

  const pending = new Set(terms)
  const matches = new Map()
  // Bound the output of each grep and retire terms that matched an earlier release.
  const batchSize = 16
  for (let i = 0; i < tags.length && pending.size; i += batchSize) {
    const refs = tags.slice(i, i + batchSize).map((tag) => `refs/tags/${tag}`)
    const output = git(
      [
        'grep',
        '-nFzHa',
        '--no-color',
        '--no-column',
        '--no-heading',
        '--no-break',
        '-f',
        '-',
        ...refs,
        '--',
        ...pathspec
      ],
      [...pending].join('\n')
    )
    // -z keeps colons in paths distinct from line numbers.
    for (const [, file, line, text] of output.matchAll(/([^\0]+)\0(\d+)\0([^\n]*)\n/g)) {
      for (const term of pending) {
        if (text.includes(term)) {
          matches.set(term, `${file.slice('refs/tags/'.length)}:${line}`)
          pending.delete(term)
        }
      }
    }
  }
  for (const term of terms) {
    console.log(`${term}\t${matches.get(term) ?? 'no local match'}`)
  }
}

const [series, path, ...terms] = process.argv.slice(2)
if (
  !/^v\d+\.\d+$/.test(series) ||
  !path ||
  !terms.length ||
  terms.some((term) => !term || /[\r\n]/.test(term))
) {
  console.error('Usage: pnpm compat:find <series> <path> <literal> [...]')
  console.error(
    `Example: pnpm compat:find v1.4 src/main/runtime/rpc "name: 'accounts.list'" "name: 'bots.roster'"`
  )
  process.exitCode = 1
} else {
  try {
    findReleaseText(series, path, [...new Set(terms)])
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
