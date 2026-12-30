import {
  type GitRuntimeOptions,
  gitReadOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'

// Git can widen markers; a per-path attribute may also shorten them. Not =======.
function markerPattern(minimum: number): RegExp {
  return new RegExp(`^(<{${minimum},}|>{${minimum},}|[|]{${minimum},}) `)
}

type Marker = { line: string; text: string }

async function grepMarkerLines(
  worktreePath: string,
  target: string[],
  options: GitRuntimeOptions,
  pattern: string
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
): Promise<{ hits: Marker[]; marker: RegExp }> {
  const readOptions = gitReadOptionsForWorktree(worktreePath, options)
  // check-attr takes the raw path following the three stage OIDs in porcelain v2 -z.
  const path = fields.slice(10).join(' ')
  const { stdout: attrs } = await gitExecFileAsync(
    ['check-attr', '-z', 'conflict-marker-size', 'working-tree-encoding', '--', path],
    readOptions
  )
  const values = attrs.split('\0')
  const configuredSize = values[2] ?? ''
  const minimum = /^\+?0*[1-6]$/.test(configuredSize) ? Number(configuredSize) : 7
  const marker = markerPattern(minimum)
  // UTF-16 and UTF-32 put one or three NULs between marker characters, in either byte order.
  const probe = `${marker.source}|([<>|][[:cntrl:]]{1,3}){${minimum}} `
  const hits = await grepMarkerLines(worktreePath, ['--', pathspec], options, probe)
  const plain = hits.filter(({ text }) => marker.test(text))
  if (plain.length === hits.length || !hits.some(({ text }) => text.includes('\0'))) {
    return { hits: plain, marker }
  }
  const encoding = values[5]
  if (!encoding || encoding === 'unspecified' || encoding === 'unset' || encoding === 'set') {
    return { hits: plain, marker }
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
      marker.source,
      '--',
      pathspec
    ],
    // Parsed on the main thread. -G leaves this empty unless a marker line changed.
    { ...readOptions, maxBuffer: 1024 * 1024 }
  )
  return { hits: addedMarkers(stdout, marker), marker }
}

function addedMarkers(patch: string, marker: RegExp): Marker[] {
  const markers: Marker[] = []
  let line = 0
  for (const [row] of patch.matchAll(/[^\n]+/g)) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(row)
    if (hunk) {
      line = Number(hunk[1])
    } else if (line && (row.startsWith('+') || row.startsWith(' '))) {
      if (row.startsWith('+') && marker.test(row.slice(1))) {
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
  const { hits: markers, marker } = await worktreeMarkers(worktreePath, pathspec, fields, options)
  if (markers.length === 0) {
    return []
  }
  const stageOids = fields.slice(7, 10).filter((oid) => /[^0]/.test(oid))
  const own = await grepMarkerLines(worktreePath, [...stageOids, '--'], options, marker.source)
  const ownTexts = new Set(own.map(({ text }) => text.trimEnd()))
  return markers.filter(({ text }) => !ownTexts.has(text.trimEnd())).map(({ line }) => line)
}
