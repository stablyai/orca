// @orca-isolated-worker -- Suite hooks own the preparation worker and SDK child bundle.
import { build } from 'esbuild'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll } from 'vitest'
import {
  ORCAD_BUNDLE_PLUGINS,
  ORCAD_COMMONJS_MODULE_OPTIONS,
  ORCAD_EXTERNAL_MODULES
} from '../../../../../config/scripts/orcad-distribution/server-bundle/orcad-entry-build.mjs'

let bundle: string

beforeAll(async () => {
  bundle = await mkdtemp(join(tmpdir(), 'orca-claude-history-worker-'))
  const entryRoot = 'src/main/native-chat/agent-session-journal/history-import'
  await build({
    ...ORCAD_COMMONJS_MODULE_OPTIONS,
    entryPoints: [
      resolve(entryRoot, 'journal-claude-import-worker-entry.ts'),
      resolve(entryRoot, 'journal-claude-selection-entry.ts')
    ],
    outdir: bundle,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ORCAD_EXTERNAL_MODULES,
    plugins: [
      {
        name: 'installed-sdk',
        setup(plugin) {
          plugin.onResolve({ filter: /^@anthropic-ai\/claude-agent-sdk$/ }, () => ({
            path: import.meta.resolve('@anthropic-ai/claude-agent-sdk'),
            external: true
          }))
        }
      },
      ...ORCAD_BUNDLE_PLUGINS
    ]
  })
})

afterAll(async () => {
  await rm(bundle, { recursive: true, force: true })
})

export function claudeImportTestEntries(selection = 'journal-claude-selection-entry.js') {
  return {
    worker: join(bundle, 'journal-claude-import-worker-entry.js'),
    selection: join(bundle, selection)
  }
}
