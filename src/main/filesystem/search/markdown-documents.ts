import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { spawnBundledRipgrep } from '../../ripgrep/bundled-ripgrep-spawn'
import { stopBundledRipgrep } from '../../ripgrep/bundled-ripgrep-stop'
import { resolveBundledRipgrepWslRouting } from '../../ripgrep/bundled-ripgrep-wsl-routing'
import {
  collectMarkdownDocuments,
  MARKDOWN_DOCUMENT_LISTING_ARGS
} from '#shared/file-listing/node-markdown-document-listing'
import {
  buildExcludePathPrefixes,
  buildExcludePathPrefixGlobs
} from '#shared/quick-open/quick-open-filter'
import { isRipgrepSpawnCwdUsable } from '#shared/ripgrep/ripgrep-process-availability'
import type { MarkdownDocument } from '#shared/file-listing/file-document'
import { spawnWorkerThread } from '../../worker-threads/worker-thread-spawn'

// Cache only the account path. HOME can differ, and either Library symlink can move.
let accountHome: Promise<string | null> | undefined

function readAccountHome(): Promise<string | null> {
  accountHome ??= new Promise<string | null>((resolve, reject) => {
    const worker = spawnWorkerThread(
      `
        const { parentPort } = require('node:worker_threads')
        const { userInfo } = require('node:os')
        let home = null
        try { home = userInfo().homedir } catch {}
        parentPort.postMessage(home)
      `,
      { eval: true, name: 'orca-markdown-account-home' }
    )
    worker.once('message', (home: string | null) => {
      if (home === null) {
        accountHome = undefined
      }
      resolve(home)
    })
    worker.once('error', reject)
    worker.once('exit', (code) =>
      reject(new Error(`Account lookup exited without a result (${code})`))
    )
  }).catch((error) => {
    accountHome = undefined
    throw error
  })
  return accountHome
}

/** A home-rooted scan must not walk ~/Library: it holds app data and online-only cloud files. */
async function macosLibraryExcludeGlobs(rootPath: string): Promise<string[]> {
  if (process.platform !== 'darwin') {
    return []
  }
  const home = await readAccountHome()
  const paths = [rootPath]
  if (home) {
    paths.push(join(home, 'Library'))
  }
  const profile = process.env.HOME
  if (profile && profile !== home) {
    paths.push(join(profile, 'Library'))
  }
  const [root, ...libraries] = await Promise.all(
    paths.map((path) => realpath(path).catch(() => null))
  )
  return root ? buildExcludePathPrefixGlobs(buildExcludePathPrefixes(root, libraries)) : []
}

export async function listMarkdownDocuments(
  rootPath: string,
  options: {
    wslDistro?: string
    signal?: AbortSignal
    excludePathPrefixes?: readonly string[]
  } = {}
): Promise<MarkdownDocument[]> {
  options.signal?.throwIfAborted()
  const { wslDistro, wslDistroForOutput: distro } = resolveBundledRipgrepWslRouting(
    rootPath,
    options.wslDistro
  )
  const libraryExcludeGlobs = await macosLibraryExcludeGlobs(rootPath)
  options.signal?.throwIfAborted()
  try {
    const child = spawnBundledRipgrep(
      [
        ...MARKDOWN_DOCUMENT_LISTING_ARGS,
        ...libraryExcludeGlobs,
        ...buildExcludePathPrefixGlobs(options.excludePathPrefixes ?? [])
      ],
      {
        cwd: rootPath,
        wslDistro,
        wslDistroForOutput: distro,
        stdio: ['ignore', 'pipe', 'pipe']
      }
    )
    return await collectMarkdownDocuments(child, rootPath, Boolean(distro), options.signal, {
      allowPartialListing: true,
      stopProcess: () => stopBundledRipgrep(child, Boolean(distro))
    })
  } catch (error) {
    // Why: a missing root has no documents, however rg reported it (spawn ENOENT, exit 2, or a mid-walk delete).
    if (!(await isRipgrepSpawnCwdUsable(rootPath))) {
      return []
    }
    throw error
  }
}
