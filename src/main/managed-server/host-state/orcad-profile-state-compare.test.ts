// The builtins compare must answer exactly as the awk filter it replaced (#65477).
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { PROFILE_STATE_BACKUP_ID_PATTERN } from '../../persistence/profile-state/backup/profile-state-backup-path'
import {
  ORCAD_POSIX_PROFILE_STATE_COMPARE,
  ORCAD_PROFILE_BACKUP_PREFIX
} from './orcad-profile-state-compare'

/** The awk version this replaced, verbatim apart from its name: the golden answers. */
const AWK_PROFILE_STATE_COMPARE = `
compare_profile_state() (
  status=0
  changes=$(LC_ALL=C diff -rq "$1" "$2" 2>&1) || status=$?
  if [ "$status" -eq 0 ]; then [ -z "$changes" ]; exit; fi
  [ "$status" -eq 1 ] && [ -n "$changes" ] || exit 1
  backups=$(printf '%s\\n' "$changes" |
    live_profiles="$1" backup_prefix=${quotePosixShell(ORCAD_PROFILE_BACKUP_PREFIX)} \\
    id_pattern=${quotePosixShell(
      PROFILE_STATE_BACKUP_ID_PATTERN.source.replace(
        /(\[[^\]]+\])\{(\d+)\}/g,
        (_, characterClass: string, count: string) => characterClass.repeat(Number(count))
      )
    )} LC_ALL=C awk '
      BEGIN {
        origin = "Only in " ENVIRON["live_profiles"] "/"
        prefix = ENVIRON["backup_prefix"]
      }
      index($0, origin) != 1 { exit 1 }
      {
        entry = substr($0, length(origin) + 1)
        separator = index(entry, ": ")
        if (!separator) exit 1
        profile = substr(entry, 1, separator - 1)
        name = substr(entry, separator + 2)
        if (profile == "" || profile == "." || profile == ".." || index(profile, "/")) exit 1
        if (index(name, prefix) != 1 || name !~ /\\.db$/) exit 1
        id = substr(name, length(prefix) + 1, length(name) - length(prefix) - 3)
        if (id !~ ENVIRON["id_pattern"] || id + 0 > ${Number.MAX_SAFE_INTEGER}) exit 1
        print profile "/" name
      }
    ') || exit 1
  newline='
'
  ambiguous=$(find "$1" "$2" -name "*$newline*" -print -quit) &&
    [ -z "$ambiguous" ] || exit 1
  printf '%s\\n' "$backups" | while IFS= read -r relative; do
    [ -f "$1/$relative" ] && [ ! -e "$2/$relative" ] || exit 1
  done
);`

const UUID = '12345678-abcd-4123-8123-123456789abc'
const backup = (id: string): string => `${ORCAD_PROFILE_BACKUP_PREFIX}${id}.db`

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function exitCode(definition: string, live: string, snapshot: string): string {
  return execFileSync(
    'sh',
    ['-c', `${definition}\ncompare_profile_state "$1" "$2"; echo $?`, 'sh', live, snapshot],
    { encoding: 'utf8' }
  ).trim()
}

const hasAwk = (() => {
  try {
    execFileSync('sh', ['-c', 'command -v awk'])
    return true
  } catch {
    return false
  }
})()

describe.skipIf(process.platform === 'win32' || !hasAwk)('profile-state compare', () => {
  it.each([
    ['a new backup', '0', [`p1/${backup(`1-${UUID}`)}`]],
    ['two new backups', '0', [`p1/${backup(`1-${UUID}`)}`, `p1/${backup(`22-${UUID}`)}`]],
    ['the largest safe id', '0', [`p1/${backup(`9007199254740991-${UUID}`)}`]],
    ['an id past the largest safe one', '1', [`p1/${backup(`9007199254740992-${UUID}`)}`]],
    ['a 17-digit id', '1', [`p1/${backup(`10000000000000000-${UUID}`)}`]],
    ['a leading zero', '1', [`p1/${backup(`01-${UUID}`)}`]],
    ['a zero id', '1', [`p1/${backup(`0-${UUID}`)}`]],
    ['an uppercase uuid', '1', [`p1/${backup(`1-${UUID.toUpperCase()}`)}`]],
    ['a non-v4 uuid', '1', [`p1/${backup(`1-${UUID.replace('-4123-', '-5123-')}`)}`]],
    ['a short uuid', '1', [`p1/${backup(`1-${UUID.slice(0, -1)}`)}`]],
    ['no number', '1', [`p1/${backup(UUID)}`]],
    ['no .db suffix', '1', [`p1/${ORCAD_PROFILE_BACKUP_PREFIX}1-${UUID}`]],
    ['another file', '1', ['p1/notes.txt']],
    ['a nested backup', '1', [`p1/nested/${backup(`1-${UUID}`)}`]],
    ['a new profile', '1', [`p2/${backup(`1-${UUID}`)}`]],
    ['a colon-space profile', '1', [`p1: x/${backup(`1-${UUID}`)}`]]
  ])('answers as awk did for %s', (_label, expected, added) => {
    const root = mkdtempSync(join(tmpdir(), 'orca-profile-compare-'))
    dirs.push(root)
    const live = join(root, 'live')
    const snapshot = join(root, 'snapshot')
    for (const dir of [live, snapshot]) {
      mkdirSync(join(dir, 'p1', 'nested'), { recursive: true })
      mkdirSync(join(dir, 'p1: x'), { recursive: true })
      writeFileSync(join(dir, 'p1', 'profile-state.db'), 'state')
    }
    for (const path of added) {
      mkdirSync(join(live, path, '..'), { recursive: true })
      writeFileSync(join(live, path), 'backup')
    }
    const golden = exitCode(AWK_PROFILE_STATE_COMPARE, live, snapshot)
    expect(golden).toBe(expected)
    expect(exitCode(ORCAD_POSIX_PROFILE_STATE_COMPARE, live, snapshot)).toBe(golden)
  })
})
