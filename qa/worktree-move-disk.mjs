// #83364: the test projects of worktree-move.mjs as Git and the file system see them. No Orca code is used
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { plain, savedTexts, snapshot } from './saved-paths.mjs'

export const ROOT = 'C:\\qamove', CTL = 'C:\\qamove-ctl', ENDS = ['a', 'b']
// the two texts Orca writes into a record's `locked`
export const KEPT = 'Orca moved this worktree to a Windows folder; this one is kept.', MOVING = 'Orca is moving a worktree to this folder ('
export const bash = (script) => { const r = spawnSync('wsl.exe', ['-d', 'qarun', '-u', 'u', '--', 'bash', '-s'], { input: script + '\n', encoding: 'utf8', timeout: 180000, windowsHide: true }); return `${r.stdout ?? ''}${r.stderr ?? ''}`.replaceAll('\0', '').trim() }
export const git = (cwd, ...args) => q.sh('git', ['-c', 'safe.directory=*', '-C', cwd, ...args])
export const main = (name) => `${ROOT}\\${name}`
export const oldLinux = (name, end) => `/home/u/qamove/${name}-${end}`
export const oldFolder = (name, end) => `\\\\wsl.localhost\\qarun\\home\\u\\qamove\\${name}-${end}`
export const same = (a, b) => plain(String(a)) === plain(String(b))

/** the old folder: every file with its rights and hash, and what Git in the distro says about it */
export const oldDisk = (name, end) => bash(`cd ${oldLinux(name, end)} && find . -type f -printf '%m ' -exec sha256sum {} \\; | sort -k3`)
export const oldGit = (name, end) => bash(`cd ${oldLinux(name, end)} && git rev-parse HEAD && (git symbolic-ref -q HEAD || echo detached) && git status --porcelain --ignored`).split('\n')

/** Git's record of each worktree, read as files */
export function records(name) {
  const root = join(main(name), '.git', 'worktrees'), text = (file) => (existsSync(file) ? readFileSync(file, 'utf8').trim() : null)
  return (existsSync(root) ? readdirSync(root) : []).sort().map((entry) => ({ entry, link: text(join(root, entry, 'gitdir')), head: text(join(root, entry, 'HEAD')), locked: text(join(root, entry, 'locked')) }))
}
export const recordOf = (name, folder) => records(name).find(({ link }) => link && same(link, `${folder}/.git`)) ?? null
export const refs = (name) => git(main(name), 'for-each-ref', '--format=%(refname) %(objectname)')

/** a new folder; `others` are files its commit does not have, ignored ones too */
export function newFolder(folder) {
  if (!existsSync(folder)) return null
  const files = [...snapshot(folder).keys()].map((file) => file.slice(file.indexOf('/') + 1)).filter((file) => file !== '.git')
  const known = new Set(git(folder, '-c', 'core.quotepath=false', 'ls-tree', '-r', '--name-only', 'HEAD').split(/\r?\n/))
  return { head: git(folder, 'rev-parse', 'HEAD'), ref: git(folder, 'rev-parse', '--symbolic-full-name', 'HEAD'), status: git(folder, 'status', '--porcelain', '--ignored'), files: files.length, missing: [...known].filter((file) => !files.includes(file)), others: files.filter((file) => !known.has(file)) }
}
export const mainFiles = (name) => [...snapshot(main(name))].filter(([file]) => !file.startsWith(`${name}/.git/`))

const ENTRY = /<key>$|\.part_key/
/** what the saved profile keeps under a folder: as the name of an entry, or as a value */
export function savedUnder(files, folder) {
  const wanted = plain(folder).replace(/^\/+/, ''), hits = savedTexts(files.filter((file) => /profile-state\.db$/.test(file)), 'qamove').filter(([, text]) => { const at = plain(text).indexOf(wanted); return at >= 0 && !/[a-z0-9_-]/.test(plain(text)[at + wanted.length] ?? '') })
  const count = (list) => Object.entries(Object.groupBy(list, ([place]) => place)).map(([place, all]) => `${place} x${all.length}`).sort()
  return { entries: count(hits.filter(([place]) => ENTRY.test(place))), values: count(hits.filter(([place]) => !ENTRY.test(place))), names: hits.filter(([place]) => ENTRY.test(place)).map(([, text]) => String(text).slice(0, 300)) }
}

// ---- a hook of Git for Windows holds the move still right after a checkout, so a crash there needs no timing
export function installHook(name) {
  mkdirSync(CTL, { recursive: true })
  writeFileSync(join(main(name), '.git', 'hooks', 'post-checkout'), '#!/bin/sh\nc=/c/qamove-ctl/$(basename "$PWD")\n[ -f "$c" ] || exit 0\necho here > "$c.reached"\n[ "$(cat "$c")" = fail ] && exit 1\nsleep 600\n')
}
export const holdAt = (folder, what) => writeFileSync(join(CTL, folder.split(/[\\/]/).pop()), what)
export const reached = (folder) => existsSync(join(CTL, folder.split(/[\\/]/).pop() + '.reached'))
export const release = () => { rmSync(CTL, { recursive: true, force: true }); mkdirSync(CTL, { recursive: true }) }
export const killHeldGit = () => q.ps(`Get-CimInstance Win32_Process | ? { $_.Name -in 'sleep.exe','sh.exe','bash.exe','git.exe' -and $_.ExecutablePath -match '\\\\Git\\\\' } | % { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`)
