import { join } from 'node:path'
import { defineConfig } from 'vitest/config'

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

/** `--mode headless` builds the core as Node and Bun get it, with the fast path on. */
export default defineConfig(({ mode }) => ({
  root,
  define: { __HEADLESS_FAST_PATH__: String(mode === 'headless') },
  plugins: [importJsdom],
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
    setupFiles: ['tests/mocha-globals.ts', ...(mode === 'headless' ? ['tests/fast-path.ts'] : [])],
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
