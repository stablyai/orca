import { watch, type FSWatcher } from 'node:fs'
import { extname, join, resolve, sep } from 'node:path'
import { runProcess } from '@orca/process-host'
import type { Plugin, ViteDevServer } from 'vite'

const SOURCES = ['src', 'addons', 'typings', 'css']
const SETTLE_MS = 200
const LIGATURES = /\/addon-ligatures\/lib\/addon-ligatures\.js(?:\?|$)/

/** Rebuilds the vendored xterm after an edit and reloads the page: open terminals would keep the old classes. */
export function createXtermDevRebuildPlugin(root = process.cwd()): Plugin {
  const packageDir = resolve(root, 'src/packages/xterm')
  let watchers: FSWatcher[] = []
  let timer: NodeJS.Timeout | undefined
  let running = false
  let editedWhileRunning = false

  async function rebuild(server: ViteDevServer): Promise<void> {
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
        server.ws.send({ type: 'full-reload' })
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
      scheduleRebuild(server)
    }
  }

  function scheduleRebuild(server: ViteDevServer): void {
    clearTimeout(timer)
    timer = setTimeout(() => void rebuild(server), SETTLE_MS)
  }

  return {
    name: 'orca-xterm-dev-rebuild',
    apply: 'serve',
    // Upstream's ES build of this addon needs Node, and the dev server serves linked UMD files as they are.
    transform: {
      filter: { id: LIGATURES },
      handler: (code) => ({
        code: `const module = { exports: {} }; const exports = module.exports; ${code}\nexport const LigaturesAddon = module.exports.LigaturesAddon`,
        map: null
      })
    },
    configureServer(server) {
      if (server.config.server.watch === null) {
        return
      }
      watchers = SOURCES.map((directory) =>
        watch(join(packageDir, directory), { recursive: true }, (_event, file) => {
          // The build writes `addons/*/{lib,source}`, which also reports the folders themselves.
          if (!file || !extname(file) || file.endsWith('.test.ts')) {
            return
          }
          const segments = file.split(sep)
          if (!segments.includes('lib') && !segments.includes('source')) {
            scheduleRebuild(server)
          }
        })
      )
    },
    closeBundle() {
      clearTimeout(timer)
      for (const watcher of watchers) {
        watcher.close()
      }
      watchers = []
    }
  }
}
