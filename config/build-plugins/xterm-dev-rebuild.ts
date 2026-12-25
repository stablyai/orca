import { watch, type FSWatcher } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { runProcess } from '@orca/process-host'
import type { Plugin } from 'rolldown'

const SOURCES = ['src', 'addons', 'typings', 'css', 'variants']
const SETTLE_MS = 200

/** Rebuilds the vendored xterm after an edit; the dev servers then reload the bundles that changed. */
export function createXtermDevRebuildPlugin(root = process.cwd()): Plugin {
  const packageDir = resolve(root, 'src/packages/xterm')
  let watchers: FSWatcher[] = []
  let timer: NodeJS.Timeout | undefined
  let running = false
  let editedWhileRunning = false

  async function rebuild(): Promise<void> {
    if (running) {
      editedWhileRunning = true
      return
    }
    running = true
    const started = Date.now()
    try {
      const result = await runProcess({
        program: process.execPath,
        args: [
          resolve(root, 'config/scripts/workspace-package-build/build-workspace-packages.mjs')
        ],
        cwd: root,
        timeoutMs: 120_000
      })
      if (result.code === 0) {
        console.info(`[xterm] rebuilt in ${((Date.now() - started) / 1000).toFixed(1)}s`)
      } else {
        console.error(
          `[xterm] build failed, keeping the last one:\n${result.stdout}${result.stderr}`
        )
      }
    } catch (error) {
      console.error('[xterm] build did not finish:', error)
    } finally {
      running = false
    }
    if (editedWhileRunning) {
      editedWhileRunning = false
      scheduleRebuild()
    }
  }

  function scheduleRebuild(): void {
    clearTimeout(timer)
    timer = setTimeout(() => void rebuild(), SETTLE_MS)
  }

  return {
    name: 'orca-xterm-dev-rebuild',
    buildStart() {
      if (!this.meta.watchMode || watchers.length > 0) {
        return
      }
      watchers = SOURCES.map((directory) =>
        watch(join(packageDir, directory), { recursive: true }, (_event, file) => {
          // `addons/*/lib` is the build's own output.
          if (file && !file.split(sep).includes('lib') && !file.endsWith('.test.ts')) {
            scheduleRebuild()
          }
        })
      )
    },
    closeWatcher() {
      clearTimeout(timer)
      for (const watcher of watchers) {
        watcher.close()
      }
      watchers = []
    }
  }
}
