import {
  type GitRuntimeOptions,
  gitReadOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'

// Seven or more: Git widens them per path. Not =======, which underlines Markdown headings.
const MARKER_LINE = /^(<{7,}|>{7,}|[|]{7,}) /
// UTF-16 and UTF-32 put one or three NULs between marker characters, in either byte order.
const WORKTREE_PROBE = `${MARKER_LINE.source}|([<>|][[:cntrl:]]{1,3}){7} `

type Marker = { line: string; text: string }

async function grepMarkerLines(
  worktreePath: string,
  target: string[],
  options: GitRuntimeOptions,
  pattern = MARKER_LINE.source
): Promise<Marker[]> {
  try {
    const { stdout } = await gitExecFileAsync(
      [
        '-c',
        'submodule.recurse=false',
        '-c',
        'grep.column=false',
        'grep',
        // A path marked -diff (often a lockfile) counts as binary, yet Git writes markers into it.
        '--text',
        '--no-color',
        '-hnE',
        '-e',
        pattern,
        ...target
      ],
      gitReadOptionsForWorktree(worktreePath, options)
    )
    return stdout
      .split('\n')
      .filter(Boolean)
      .map((hit) => {
        const colon = hit.indexOf(':')
        return { line: hit.slice(0, colon), text: hit.slice(colon + 1) }
      })
  } catch (error) {
    // Exit 1 is no match.
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 1) {
      return []
    }
    throw error
  }
}

// grep reads raw worktree bytes. Diff sees the text Git would stage after working-tree-encoding.
async function worktreeMarkers(
  worktreePath: string,
  pathspec: string,
  fields: readonly string[],
  options: GitRuntimeOptions
): Promise<Marker[]> {
  const hits = await grepMarkerLines(worktreePath, ['--', pathspec], options, WORKTREE_PROBE)
  const plain = hits.filter(({ text }) => MARKER_LINE.test(text))
  if (plain.length === hits.length || !hits.some(({ text }) => text.includes('\0'))) {
    return plain
  }

  const readOptions = gitReadOptionsForWorktree(worktreePath, options)
  // check-attr takes the raw path following the three stage OIDs in porcelain v2 -z.
  const path = fields.slice(10).join(' ')
  const { stdout: attrs } = await gitExecFileAsync(
    ['check-attr', '-z', 'working-tree-encoding', '--', path],
    readOptions
  )
  const encoding = attrs.split('\0')[2]
  if (!encoding || encoding === 'unspecified' || encoding === 'unset' || encoding === 'set') {
    return plain
  }

  const ours = fields[8]!
  const { stdout } = await gitExecFileAsync(
    [
      'diff',
      /[^0]/.test(ours) ? '--ours' : '--theirs',
      '--no-ext-diff',
      '--no-textconv',
      '--no-color',
      '--text',
      '-U0',
      '--inter-hunk-context=0',
      '-G',
      MARKER_LINE.source,
      '--',
      pathspec
    ],
    // Parsed on the main thread. -G leaves this empty unless a marker line changed.
    { ...readOptions, maxBuffer: 1024 * 1024 }
  )
  return addedMarkers(stdout)
}

function addedMarkers(patch: string): Marker[] {
  const markers: Marker[] = []
  let line = 0
  for (const [row] of patch.matchAll(/[^\n]+/g)) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(row)
    if (hunk) {
      line = Number(hunk[1])
    } else if (line && (row.startsWith('+') || row.startsWith(' '))) {
      if (row.startsWith('+') && MARKER_LINE.test(row.slice(1))) {
        markers.push({ line: String(line), text: row.slice(1) })
      }
      line += 1
    }
  }
  return markers
}

/** Lines of the worktree file with a conflict marker that no stage has as its own text. */
export async function findLeftoverConflictMarkers(
  worktreePath: string,
  pathspec: string,
  unmergedRecord: string,
  options: GitRuntimeOptions
): Promise<string[]> {
  const fields = unmergedRecord.split(' ')
  const markers = await worktreeMarkers(worktreePath, pathspec, fields, options)
  if (markers.length === 0) {
    return []
  }
  const stageOids = fields.slice(7, 10).filter((oid) => /[^0]/.test(oid))
  const own = await grepMarkerLines(worktreePath, [...stageOids, '--'], options)
  const ownTexts = new Set(own.map(({ text }) => text.trimEnd()))
  return markers.filter(({ text }) => !ownTexts.has(text.trimEnd())).map(({ line }) => line)
}
