import { app } from 'electron'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { memoizeSuccessfulLoad } from '#shared/concurrency/memoize-successful-load'
import { SOURCE_BUILD_FILENAME, type SourceBuild } from '#shared/updater/source-build'

const COMMIT_ID = /^[0-9a-f]{40}$/

let loaded: SourceBuild | null = null

function parseSourceBuild(text: string): SourceBuild | null {
  const value: unknown = JSON.parse(text)
  if (
    value &&
    typeof value === 'object' &&
    'checkout' in value &&
    typeof value.checkout === 'string' &&
    'commit' in value &&
    typeof value.commit === 'string' &&
    COMMIT_ID.test(value.commit)
  ) {
    return {
      checkout: value.checkout,
      commit: value.commit,
      uncommitted: 'uncommitted' in value && value.uncommitted === true,
      ...('carried' in value && typeof value.carried === 'string' && COMMIT_ID.test(value.carried)
        ? { carried: value.carried }
        : {})
    }
  }
  return null
}

/** Null for official apps, which have no such file. */
export const loadSourceBuild = memoizeSuccessfulLoad(async () => {
  if (process.platform === 'darwin' && app.isPackaged) {
    loaded = await readFile(join(process.resourcesPath, SOURCE_BUILD_FILENAME), 'utf8')
      .then(parseSourceBuild)
      .catch(() => null)
  }
  return loaded
})

/** Known once the updater service has loaded, which awaits `loadSourceBuild`. */
export function getSourceBuild(): SourceBuild | null {
  return loaded
}
