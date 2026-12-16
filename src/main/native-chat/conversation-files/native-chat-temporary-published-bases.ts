import { isAbsolute, resolve } from 'node:path'
import { realpath } from 'node:fs/promises'
import { temporaryArchiveOid, type TemporaryStorageGit } from './native-chat-temporary-archive-git'
import type { TemporaryPublishedBase } from './native-chat-temporary-recovery-record'

export function temporaryPublishedUrl(value: string): boolean {
  if (/^git@[^\s/:]+:[^\s]+$/.test(value)) {
    return true
  }
  try {
    const url = new URL(value)
    return (
      ['https:', 'ssh:'].includes(url.protocol) &&
      !url.password &&
      (url.protocol === 'ssh:' || !url.username) &&
      !url.search &&
      !url.hash
    )
  } catch {
    return false
  }
}

export async function temporaryPublishedBases(
  source: string,
  git: TemporaryStorageGit,
  publishedRepositories: readonly string[] = []
): Promise<TemporaryPublishedBase[]> {
  const pending = [source, ...publishedRepositories.slice(0, 16)]
  const visited = new Set<string>()
  const bases = new Map<string, TemporaryPublishedBase>()
  while (pending.length && visited.size < 16) {
    const path = await realpath(pending.pop()!).catch(() => null)
    if (!path || visited.has(path)) {
      continue
    }
    visited.add(path)
    const remotes = await git(path, ['remote']).then(
      (output) => output.split('\n').filter(Boolean).slice(0, 32),
      () => []
    )
    for (const remote of remotes) {
      if (!/^[a-zA-Z0-9_.-]+$/.test(remote)) {
        continue
      }
      const url = (
        await git(path, ['config', '--get', '--default=', `remote.${remote}.url`])
      ).trim()
      if (!temporaryPublishedUrl(url)) {
        if (isAbsolute(url)) {
          pending.push(resolve(url))
        }
        continue
      }
      const refs = (
        await git(path, [
          'for-each-ref',
          '--count=512',
          '--sort=-committerdate',
          '--format=%(objectname) %(refname)',
          `refs/remotes/${remote}/`
        ])
      )
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          const [oid, name] = line.split(' ')
          return { oid, name: name.replace(`refs/remotes/${remote}/`, 'refs/heads/') }
        })
      if (refs.length > 20_000 || refs.some((ref) => !temporaryArchiveOid.test(ref.oid))) {
        throw new Error('Published recovery refs cannot be verified')
      }
      const existing = bases.get(url) ?? { url, refs: [], localPaths: [] }
      existing.refs.push(...refs)
      existing.localPaths.push(path)
      bases.set(url, existing)
    }
  }
  const result: TemporaryPublishedBase[] = []
  for (const base of bases.values()) {
    const refs = [...new Map(base.refs.map((ref) => [ref.oid, ref])).values()]
    const available = (
      await git(
        source,
        ['cat-file', '--batch-check=%(objectname) %(objecttype)'],
        `${refs.map((ref) => ref.oid).join('\n')}\n`
      )
    ).split('\n')
    base.refs = refs.filter((_ref, index) => available[index]?.endsWith(' commit'))
    base.localPaths = [...new Set(base.localPaths)]
    if (base.refs.length) {
      result.push(base)
    }
  }
  return result
}
