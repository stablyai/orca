import { join } from 'node:path'
import { defineConfig } from 'vitest/config'
import { enableBunHooks } from './scripts/bun-hooks.mjs'

const root = import.meta.dirname

/** Vite's aliases do not reach `require`, which is how xterm's tests load jsdom. */
const importJsdom = {
  name: 'xterm-import-jsdom',
  enforce: 'pre' as const,
  transform(code: string, id: string) {
    return id.endsWith('.test.ts')
      ? code.replace("import jsdom = require('jsdom')", "import jsdom from 'jsdom'")
      : undefined
  }
}

/** `--mode bun` tests the source as the Bun AOT builds compile it. */
const bunHooks = {
  name: 'xterm-bun-hooks',
  enforce: 'pre' as const,
  transform(code: string, id: string) {
    return code.includes('// #bun') && /[\\/]src[\\/]common[\\/]/.test(id)
      ? enableBunHooks(code, id)
      : undefined
  }
}

export default defineConfig(({ mode }) => ({
  root,
  plugins: mode === 'bun' ? [importJsdom, bunHooks] : [importJsdom],
  resolve: {
    alias: [
      { find: 'chai', replacement: join(root, 'tests/chai.ts') },
      { find: 'jsdom', replacement: join(root, 'tests/jsdom.ts') },
      { find: /^(common|browser)\//, replacement: `${join(root, 'src')}/$1/` }
    ]
  },
  test: {
    environment: 'node',
    globals: true,
    setupFiles: ['tests/mocha-globals.ts'],
    include: ['src/**/*.test.ts', 'addons/*/src/**/*.test.ts', 'tests/**/*.test.ts'],
    exclude: [
      '**/node_modules/**',
      // Helpers without tests.
      '**/TestUtils.test.ts',
      // Needs node-pty and upstream's escape-sequence recordings.
      'src/browser/Terminal2.test.ts',
      // Reads 11 MB of upstream's sample images.
      'addons/addon-image/src/IIPMetrics.test.ts',
      // Reads 800 KB of upstream's sample fonts.
      'addons/addon-ligatures/src/fontLigatures/index.test.ts',
      // Needs jsdom's computed styles.
      'src/browser/services/MouseCoordsService.test.ts',
      // Its stub elements predate Orca's composition rewrite, which src/renderer tests cover.
      'src/browser/input/CompositionHelper.test.ts'
    ],
    maxWorkers: 2
  }
}))
