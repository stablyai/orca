import { appendFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { Plugin } from 'vite'

/** Lists the files a build bundled, so its output is only reused when all of them were hashed. */
export function createBuildModuleRecorderPlugin(file: string): Plugin {
  return {
    name: 'orca-build-module-recorder',
    buildEnd() {
      const files = [...this.getModuleIds()].filter((id) => isAbsolute(id))
      appendFileSync(file, `${files.join('\n')}\n`)
    }
  }
}
