import { resolve } from 'node:path'
import { build } from 'esbuild'
import { createWorkspaceSourceResolver } from '../../../config/scripts/workspace/source-exports/workspace-source-exports.mjs'

const root = resolve(import.meta.dirname, '../../..')
const directory = import.meta.dirname

await build({
  absWorkingDir: root,
  entryPoints: {
    engine: resolve(directory, 'src/knowledge-worker-service.ts'),
    codec: resolve(directory, 'src/knowledge-record-codec.ts'),
    'publication-request': resolve(directory, 'src/knowledge-publication-request.ts'),
    source: resolve(directory, 'src/knowledge-source-file-stream.ts')
  },
  outdir: resolve(directory, 'dist'),
  outExtension: { '.js': '.cjs' },
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  alias: createWorkspaceSourceResolver(root).esbuildAliases,
  logLevel: 'info'
})
