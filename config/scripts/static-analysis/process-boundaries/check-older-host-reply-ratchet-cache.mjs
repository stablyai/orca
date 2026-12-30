import { hash } from 'node:crypto'
import path from 'node:path'
import { analysisSignature } from '../clone-result-cache/analysis-signature.mjs'
import { openCloneResultCache } from '../clone-result-cache/clone-result-cache.mjs'

const queries = ['realpath', 'directoryExists', 'fileExists', 'readFile']

function fingerprint(query, value) {
  if (value === undefined) {
    return null
  }
  return query === 'readFile' ? hash('sha256', value, 'base64url') : value
}

function matches(root, host, previous) {
  try {
    return (
      previous.readFile.length > 0 &&
      queries.every((query) =>
        previous[query].every(([relative, expected]) => {
          const file = path.posix.join(root, relative)
          if (
            file !== root &&
            !file.startsWith(`${root}/`) &&
            !`${file}/`.includes('/node_modules/')
          ) {
            return false
          }
          return fingerprint(query, host[query](file)) === expected
        })
      )
    )
  } catch {
    return false
  }
}

function recordInputs(root, host) {
  const observed = {}
  const paths = new Map()
  let stable = true
  // A directory listing or environment lookup is outside the replayable set.
  for (const query of ['getDirectories', 'readDirectory', 'getEnvironmentVariable']) {
    const original = host[query]
    if (!original) {
      continue
    }
    host[query] = (...args) => {
      stable = false
      return original.call(host, ...args)
    }
  }
  for (const query of queries) {
    const original = host[query]
    const results = new Map()
    observed[query] = results
    host[query] = (file) => {
      const value = original.call(host, file)
      const result = fingerprint(query, value)
      let relative = paths.get(file)
      if (relative === undefined) {
        relative = path.posix.relative(root, file)
        paths.set(file, relative)
        if (path.posix.join(root, relative) !== file) {
          stable = false
        }
      }
      if (results.has(relative) && results.get(relative) !== result) {
        stable = false
      }
      results.set(relative, result)
      return value
    }
  }
  return () => stable && Object.fromEntries(queries.map((query) => [query, [...observed[query]]]))
}

// Replay the compiler's reads on both sides, including failed lookups a new file could satisfy.
export function checkWithReplyCache(root, host, entry, check) {
  if (
    process.env.CI ||
    process.env.ORCA_OLDER_HOST_REPLY_CACHE === '0' ||
    host.getCurrentDirectory().split(path.sep).join('/') !== root
  ) {
    return check()
  }
  // An absolute import in a sibling worktree can still point into this one.
  const key = hash(
    'sha256',
    JSON.stringify([root, host.getDefaultLibLocation(), host.useCaseSensitiveFileNames()])
  )
  // Keep each checkout's ~1 MiB input log separate. The cache retains four recent files per prefix.
  const cache = openCloneResultCache(root, {
    name: `older-host-replies/${key[0]}`,
    disableVariable: 'ORCA_OLDER_HOST_REPLY_CACHE',
    signature: () => hash('sha256', key + analysisSignature(entry, ['typescript-api'])),
    maxEntries: 1
  })
  const previous = cache.get(key)
  if (previous && matches(root, host, previous)) {
    cache.save()
    return []
  }
  const inputs = recordInputs(root, host)
  const broken = check()
  const observed = broken.length === 0 && inputs()
  if (observed) {
    cache.set(key, observed)
    cache.save()
  }
  return broken
}
