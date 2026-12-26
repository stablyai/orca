import { readFile } from 'node:fs/promises'
import path from 'node:path'

// Release checkouts install only mobile, so the WebView engine compiles the TypeScript instead of loading xterm's lib/.
const XTERM_ROOT = path.resolve(import.meta.dirname, '../../src/packages/xterm')
const VERSION_MODULE = path.join(XTERM_ROOT, 'src', 'common', 'Version.ts')
const VERSION_PATTERN = /(export const XTERM_VERSION = ')[^']+(';)/

/** Mirrors xterm's own build: npm fills in the version when it publishes. */
const stampVersionPlugin = {
  name: 'orca-xterm-version',
  setup(build) {
    build.onLoad({ filter: /[\\/]src[\\/]common[\\/]Version\.ts$/ }, async (args) => {
      if (path.resolve(args.path) !== VERSION_MODULE) {
        return undefined
      }
      const manifest = await readFile(path.join(XTERM_ROOT, 'package.json'), 'utf8')
      const { version } = JSON.parse(manifest)
      const source = await readFile(args.path, 'utf8')
      if (!VERSION_PATTERN.test(source)) {
        throw new Error('xterm no longer declares XTERM_VERSION in src/common/Version.ts')
      }
      return { contents: source.replace(VERSION_PATTERN, `$1${version}$2`), loader: 'ts' }
    })
  }
}

/** The headless fast path needs Node, so no browser build may contain it. Its imports resolve to unused names. */
const hideFastPathPlugin = {
  name: 'orca-xterm-hide-fast-path',
  setup(build) {
    build.onLoad({ filter: /[\\/]src[\\/]common[\\/]fast[\\/]/ }, async (args) => {
      const source = await readFile(args.path, 'utf8')
      const names = [...source.matchAll(/^export (?:function|let|class) (\w+)/gm)]
      return { contents: names.map(([, name]) => `export let ${name};`).join('\n') }
    })
    build.onEnd(({ metafile }) => {
      const inputs = Object.values(metafile?.outputs ?? {}).flatMap((output) =>
        Object.entries(output.inputs)
      )
      if (
        inputs.length === 0 ||
        inputs.some(([file, { bytesInOutput }]) => file.includes('/common/fast/') && bytesInOutput)
      ) {
        return { errors: [{ text: 'src/common/fast is used outside __HEADLESS_FAST_PATH__' }] }
      }
      return undefined
    })
  }
}

/** esbuild options that bundle the terminal's `@xterm` packages from the repo's TypeScript. */
export function vendoredXtermBuildOptions() {
  return {
    alias: {
      '@xterm/xterm': path.join(XTERM_ROOT, 'src/browser/public/Terminal.ts'),
      '@xterm/addon-unicode11': path.join(
        XTERM_ROOT,
        'addons/addon-unicode11/src/Unicode11Addon.ts'
      ),
      '@xterm/addon-webgl': path.join(XTERM_ROOT, 'addons/addon-webgl/src/WebglAddon.ts'),
      common: path.join(XTERM_ROOT, 'src/common'),
      browser: path.join(XTERM_ROOT, 'src/browser')
    },
    define: { __HEADLESS_FAST_PATH__: 'false' },
    metafile: true,
    // Set here so the result does not depend on which tsconfig esbuild finds above each file.
    tsconfigRaw: {
      compilerOptions: { experimentalDecorators: true, useDefineForClassFields: false }
    },
    plugins: [stampVersionPlugin, hideFastPathPlugin]
  }
}
