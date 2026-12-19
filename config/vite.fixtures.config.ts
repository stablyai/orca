import { resolve } from 'node:path'
import { mergeConfig } from 'vite'
import webConfig from './vite.web.config.ts'
import { transformPluginSource } from '../src/main/plugins/source-loading/plugin-source-sucrase-transform.ts'

// Dev-only component fixture explorer; never part of a production build input.
// Must run before the React plugin, or the React Compiler rewrites the panel as a React component.
const bundledPluginSources = {
  name: 'quibo-bundled-plugin-sources',
  enforce: 'pre' as const,
  transform: (code: string, id: string) =>
    id.includes('/resources/plugins/launch/') && /\.tsx?$/.test(id)
      ? { code: transformPluginSource(id, code), map: null }
      : null
}

export default mergeConfig(
  { ...webConfig, plugins: [bundledPluginSources, ...(webConfig.plugins ?? [])] },
  {
    tsconfig: resolve('config/tsconfig.web.json'),
    cacheDir: resolve('.cache/vite/fixtures'),
    base: '/',
    // Lets a fixture render a bundled plugin panel, compiled as the app compiles it.
    resolve: {
      alias: [
        {
          find: /^orca(\/jsx-runtime)?$/,
          replacement: resolve('src/shared/plugins/declarative/runtime/orca-module.ts')
        }
      ]
    },
    server: {
      host: '127.0.0.1',
      warmup: {
        clientFiles: ['./src/component-fixtures/component-fixture-explorer.tsx']
      }
    },
    // Pre-crawl fixtures to prevent lazy dependency re-optimization from loading two React copies.
    optimizeDeps: {
      entries: ['fixtures.html', 'src/**/*.fixture.tsx']
    },
    build: {
      outDir: resolve('.cache/fixtures/build'),
      rollupOptions: {
        input: resolve('src/renderer/fixtures.html')
      }
    }
  }
)
