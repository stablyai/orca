import { resolve } from 'node:path'
import { externalizeDepsPlugin } from 'electron-vite'
import { build, type InlineConfig, type Plugin, type ResolvedConfig } from 'vite'
import { ELECTRON_REQUIRE_RE } from './built-main-entry-isolation'
import { ignoreIneffectiveDynamicImport } from './rollup-warning-filter'

const WORKERS = [
  {
    entry: 'src/main/native-chat/agent-session-journal/journal-sql-reader-entry.ts',
    fileName: 'journal-sql-reader-entry.js',
    budget: 1_900_000
  },
  {
    entry: 'src/main/utility-worker-host/utility-worker-host-entry.ts',
    fileName: 'utility-worker-host-entry.js',
    budget: 64 * 1024
  }
]

/** Separate builds keep worker modules out of the shared Electron, daemon and CLI chunks. */
export function createIsolatedWorkerEntriesPlugin(
  shared: Pick<InlineConfig, 'define' | 'resolve' | 'plugins'>,
  externalizeDeps: NonNullable<Parameters<typeof externalizeDepsPlugin>[0]>
): Plugin {
  let main: ResolvedConfig
  return {
    name: 'orca-isolated-worker-entries',
    configResolved(config) {
      main = config
    },
    async buildStart() {
      for (const { entry, fileName, budget } of WORKERS) {
        const result = await build({
          ...shared,
          root: main.root,
          mode: main.mode,
          envPrefix: main.envPrefix,
          configFile: false,
          logLevel: 'silent',
          plugins: [shared.plugins, externalizeDepsPlugin(externalizeDeps)],
          ssr: { noExternal: true },
          build: {
            ssr: true,
            write: false,
            target: main.build.target,
            minify: main.build.minify,
            sourcemap: main.build.sourcemap,
            lib: { entry: resolve(main.root, entry), formats: ['cjs'], fileName: () => fileName },
            rollupOptions: {
              external: ['electron', /^electron\//],
              onwarn: ignoreIneffectiveDynamicImport,
              output: {
                charset: 'ascii',
                format: 'cjs',
                entryFileNames: fileName,
                codeSplitting: false
              }
            }
          }
        })
        const output = (Array.isArray(result) ? result : [result]).flatMap((bundle) =>
          'output' in bundle ? bundle.output : []
        )
        const [chunk] = output
        const mapName = `${fileName}.map`
        if (
          chunk?.type !== 'chunk' ||
          !chunk.isEntry ||
          chunk.fileName !== fileName ||
          output.slice(1).some((asset) => asset.type !== 'asset' || asset.fileName !== mapName)
        ) {
          this.error(
            `Expected one isolated worker bundle for ${fileName}, got ${output.map((asset) => asset.fileName).join(', ') || 'no output'}`
          )
        }
        if (ELECTRON_REQUIRE_RE.test(chunk.code)) {
          this.error(`${fileName} runs under plain Node and cannot load Electron`)
        }
        const bytes = Buffer.byteLength(chunk.code)
        if (main.build.minify && bytes > budget) {
          this.error(`${fileName} is ${bytes} bytes (budget ${budget})`)
        }
        for (const id of chunk.moduleIds) {
          this.addWatchFile(id)
        }
        this.emitFile({ type: 'asset', fileName, source: chunk.code })
        if (chunk.map) {
          this.emitFile({ type: 'asset', fileName: mapName, source: chunk.map.toString() })
        }
      }
    }
  }
}
